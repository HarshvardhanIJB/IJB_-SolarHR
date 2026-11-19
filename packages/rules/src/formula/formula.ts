import { daysInMonth, isBusinessDate, parseDate, toEpochDay, type BusinessDate } from '../dates';
import { RulesError, type RulesErrorCode } from '../errors';
import type { FieldValue, FormulaType, PackDefinition, VariableDeclaration } from '../model';
import {
  HUNDRED,
  ROUNDING_MODES,
  add,
  absR,
  cmp,
  div,
  eq,
  isInteger,
  mul,
  neg,
  parseDecimal,
  rational,
  roundMoney,
  roundToInteger,
  sub,
  type Rational,
  type RoundingMode,
} from '../rational';
import { evaluateLookup, evaluateSlabs } from '../tables';
import { amount, formatValue, money, num, scalarFromField, type Value } from '../values';
import {
  DEFAULT_LIMITS,
  FormulaError,
  LITERAL_TYPES,
  diagnostic,
  position,
  type FormulaDiagnostic,
  type FormulaLimits,
  type Node,
  type Span,
} from './ast';
import { Checker, describe, type CheckEnv, type References, type StaticType } from './checker';
import { parseFormula } from './parser';

// ---------------------------------------------------------------- environment & compilation

export interface FormulaEnvInput {
  /** Context variables the caller will supply, with their types. */
  readonly variables?: Readonly<Record<string, FormulaType>> | readonly VariableDeclaration[];
  /** Other components this formula may reference, with their result types. */
  readonly components?: Readonly<Record<string, FormulaType>>;
  /** Rule pack definitions available as `pack.field`. */
  readonly packs?: Iterable<PackDefinition> | ReadonlyMap<string, PackDefinition>;
}

/** Expected result: a formula type, `amount` (unrounded money allowed) or `any`. */
export type ResultType = FormulaType | 'amount' | 'any';

export interface CompileOptions {
  readonly result?: ResultType;
  readonly limits?: Partial<FormulaLimits>;
}

export interface CompiledFormula {
  readonly source: string;
  readonly ast: Node;
  readonly type: StaticType;
  readonly references: References;
  readonly variableTypes: ReadonlyMap<string, FormulaType>;
  readonly limits: FormulaLimits;
}

export function limitsOf(partial?: Partial<FormulaLimits>): FormulaLimits {
  return { ...DEFAULT_LIMITS, ...(partial ?? {}) };
}

function entries<T>(input: Readonly<Record<string, T>> | undefined): [string, T][] {
  return input ? Object.keys(input).map((k) => [k, input[k] as T]) : [];
}

export function buildCheckEnv(env: FormulaEnvInput): CheckEnv {
  const variables = new Map<string, FormulaType>(
    Array.isArray(env.variables)
      ? (env.variables as readonly VariableDeclaration[]).map((v) => [v.name, v.type] as const)
      : entries(env.variables as Readonly<Record<string, FormulaType>> | undefined),
  );
  const components = new Map<string, FormulaType>(entries(env.components));
  const packs = new Map<string, PackDefinition>();
  if (env.packs instanceof Map) {
    for (const [k, p] of env.packs as ReadonlyMap<string, PackDefinition>) packs.set(k, p);
  } else if (env.packs) {
    for (const p of env.packs as Iterable<PackDefinition>) packs.set(p.key, p);
  }
  return { variables, components, packs };
}

function resultIssue(type: StaticType, expected: ResultType): string | undefined {
  if (type === 'error' || expected === 'any') return undefined;
  if (expected === type) return undefined;
  if (expected === 'amount' && type === 'money') return undefined;
  if (expected === 'money' && type === 'amount') {
    return 'The result is an unrounded amount; wrap it in a rounding function such as round_rupee(…) or round_paise(…).';
  }
  return `The formula must give ${describeResult(expected)} but gives ${describe(type)}.`;
}

function describeResult(t: ResultType): string {
  return t === 'any' ? 'a value' : describe(t);
}

/** Validate without throwing: every positioned diagnostic, plus the compiled formula when valid. */
export function checkFormula(
  source: string,
  env: FormulaEnvInput | CheckEnv,
  options: CompileOptions = {},
):
  | { ok: true; compiled: CompiledFormula; diagnostics: [] }
  | { ok: false; diagnostics: FormulaDiagnostic[] } {
  const limits = limitsOf(options.limits);
  const parsed = parseFormula(source, limits);
  if (!parsed.ok) return { ok: false, diagnostics: [parsed.diagnostic] };
  const checkEnv =
    'variables' in env && env.variables instanceof Map
      ? (env as CheckEnv)
      : buildCheckEnv(env as FormulaEnvInput);
  const checker = new Checker(source, checkEnv);
  const type = checker.check(parsed.ast);
  const final = type === 'slabs' || type === 'lookup' ? 'error' : type;
  if (final !== type) {
    checker.diagnostics.push(
      diagnostic(
        source,
        'TYPE_MISMATCH',
        'A rule table is not a value; use slab(…) or lookup(…).',
        parsed.ast.span,
      ),
    );
  }
  const issue = resultIssue(final, options.result ?? 'any');
  if (issue) {
    checker.diagnostics.push(
      diagnostic(source, 'RESULT_TYPE', issue, parsed.ast.span, {
        expected: options.result ?? 'any',
        found: final,
      }),
    );
  }
  if (checker.diagnostics.length > 0) return { ok: false, diagnostics: checker.diagnostics };
  const refs = checker.references();
  const variableTypes = new Map<string, FormulaType>();
  for (const name of refs.variables)
    variableTypes.set(name, checkEnv.variables.get(name) as FormulaType);
  return {
    ok: true,
    diagnostics: [],
    compiled: { source, ast: parsed.ast, type: final, references: refs, variableTypes, limits },
  };
}

/** Parse and type-check; throws FormulaError with all diagnostics when invalid. */
export function compileFormula(
  source: string,
  env: FormulaEnvInput | CheckEnv,
  options: CompileOptions = {},
): CompiledFormula {
  const result = checkFormula(source, env, options);
  if (!result.ok) throw new FormulaError(result.diagnostics);
  return result.compiled;
}

// ---------------------------------------------------------------- evaluation

/** Inputs: money is bigint paise; numbers are bigint, safe integers, exact decimal strings or Rationals. */
export type InputValue = bigint | number | string | boolean | Rational | Value;

/** Rule values for `pack.field`; bound to a date and scope by the caller (see ruleAccess()). */
export interface RuleAccess {
  field(pack: string, field: string): { readonly value: FieldValue; readonly versionId: string };
}

export interface EvaluateOptions {
  /** Evaluation date: used for slab month overrides and (via `rules`) rule resolution. */
  readonly date: BusinessDate;
  readonly variables?: Readonly<Record<string, InputValue>> | ReadonlyMap<string, InputValue>;
  readonly rules?: RuleAccess;
  /** Record explain steps (default true). */
  readonly explain?: boolean;
}

export interface ExplainStep {
  /** Nesting level, 0 = the whole formula. */
  readonly depth: number;
  /** Source text of this sub-expression. */
  readonly text: string;
  /** Display value (₹ with Indian grouping, % for rates). */
  readonly value: string;
  readonly raw: Value;
  readonly rule?: { readonly pack: string; readonly field: string; readonly versionId: string };
  /** For if(): which branch was taken. */
  readonly note?: 'then' | 'else';
}

export interface EvaluationResult {
  readonly value: Value;
  readonly steps: readonly ExplainStep[];
  /** Rule versions this evaluation read. */
  readonly versionIds: readonly string[];
}

/** A runtime failure, positioned on the sub-expression that failed. */
export class FormulaEvalError extends RulesError {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly column: number;
  constructor(
    code: RulesErrorCode,
    message: string,
    source: string,
    span: Span,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    const pos = position(source, span.start);
    super(code, `${message} (line ${pos.line}, column ${pos.column})`, details);
    this.name = 'FormulaEvalError';
    this.start = span.start;
    this.end = span.end;
    this.line = pos.line;
    this.column = pos.column;
  }
}

export interface Budget {
  used: number;
  readonly max: number;
}

type MutableStep = { -readonly [K in keyof ExplainStep]: ExplainStep[K] };

function toRat(v: Value): Rational {
  if (v.t === 'money') return rational(v.v);
  if (v.t === 'amount' || v.t === 'number') return v.v;
  throw new RulesError('TYPE_MISMATCH', `Expected a number or money, got ${v.t}.`);
}
const moneyLike = (v: Value) => v.t === 'money' || v.t === 'amount';

export function inputToValue(name: string, type: FormulaType, input: InputValue): Value {
  const bad = () =>
    new RulesError('VARIABLE_TYPE', `Variable "${name}" must be ${type}.`, { name, type });
  if (typeof input === 'object' && input !== null && 't' in input) {
    const v = input as Value;
    if (v.t === type) return v;
    throw bad();
  }
  switch (type) {
    case 'money':
      if (typeof input !== 'bigint') throw bad();
      return money(input);
    case 'number':
      if (typeof input === 'bigint') return num(rational(input));
      if (typeof input === 'number') {
        if (!Number.isSafeInteger(input)) throw bad(); // no floating point
        return num(rational(BigInt(input)));
      }
      if (typeof input === 'string') return num(parseDecimal(input, 30, 12));
      if (
        typeof input === 'object' &&
        input !== null &&
        typeof input.n === 'bigint' &&
        typeof input.d === 'bigint'
      ) {
        return num(rational(input.n, input.d));
      }
      throw bad();
    case 'boolean':
      if (typeof input !== 'boolean') throw bad();
      return { t: 'boolean', v: input };
    case 'text':
      if (typeof input !== 'string') throw bad();
      return { t: 'text', v: input };
    case 'date':
      if (!isBusinessDate(input)) throw bad();
      return { t: 'date', v: input };
  }
}

function readInput(variables: EvaluateOptions['variables'], name: string): InputValue | undefined {
  if (!variables) return undefined;
  if (variables instanceof Map) return (variables as ReadonlyMap<string, InputValue>).get(name);
  const record = variables as Readonly<Record<string, InputValue>>;
  return Object.prototype.hasOwnProperty.call(record, name) ? record[name] : undefined;
}

export function bindVariables(
  compiled: CompiledFormula,
  variables: EvaluateOptions['variables'],
): Map<string, Value> {
  const values = new Map<string, Value>();
  for (const [name, type] of compiled.variableTypes) {
    const input = readInput(variables, name);
    if (input === undefined)
      throw new RulesError('VARIABLE_MISSING', `Variable "${name}" has no value.`, { name });
    values.set(name, inputToValue(name, type, input));
  }
  return values;
}

export class Evaluator {
  readonly steps: MutableStep[] = [];
  readonly versionIds = new Set<string>();
  private depth = 0;
  private current: MutableStep | undefined;

  constructor(
    private readonly source: string,
    private readonly date: BusinessDate,
    private readonly variables: ReadonlyMap<string, Value>,
    private readonly components: ReadonlyMap<string, Value>,
    private readonly rules: RuleAccess | undefined,
    private readonly budget: Budget,
    private readonly explain: boolean,
  ) {
    parseDate(date);
  }

  evaluate(node: Node): Value {
    if (++this.budget.used > this.budget.max) {
      throw new FormulaEvalError(
        'STEP_LIMIT',
        `Evaluation exceeded ${this.budget.max} steps.`,
        this.source,
        node.span,
      );
    }
    const record = this.explain && !LITERAL_TYPES.has(node.type);
    const step: MutableStep | undefined = record
      ? {
          depth: this.depth,
          text: this.source.slice(node.span.start, node.span.end),
          value: '',
          raw: { t: 'boolean', v: false },
        }
      : undefined;
    if (step) this.steps.push(step);
    const parent = this.current;
    this.current = step;
    this.depth++;
    try {
      const value = this.run(node);
      if (step) {
        step.raw = value;
        step.value = formatValue(value);
      }
      return value;
    } catch (error) {
      if (error instanceof FormulaEvalError) throw error;
      if (error instanceof RulesError)
        throw new FormulaEvalError(
          error.code,
          error.message,
          this.source,
          node.span,
          error.details,
        );
      throw error;
    } finally {
      this.depth--;
      this.current = parent;
    }
  }

  private rule(pack: string, field: string): FieldValue {
    if (!this.rules)
      throw new RulesError('NO_RULE', `No rules are bound for "${pack}.${field}".`, {
        pack,
        field,
      });
    const { value, versionId } = this.rules.field(pack, field);
    this.versionIds.add(versionId);
    if (this.current) this.current.rule = { pack, field, versionId };
    return value;
  }

  private run(node: Node): Value {
    switch (node.type) {
      case 'number':
        return node.pct ? { t: 'number', v: node.value, pct: true } : num(node.value);
      case 'money':
        return money(node.paise);
      case 'text':
        return { t: 'text', v: node.value };
      case 'boolean':
        return { t: 'boolean', v: node.value };
      case 'ref': {
        const value = this.components.get(node.name) ?? this.variables.get(node.name);
        if (!value)
          throw new RulesError('VARIABLE_MISSING', `"${node.name}" has no value.`, {
            name: node.name,
          });
        return value;
      }
      case 'rule': {
        const value = scalarFromField(this.rule(node.pack, node.field));
        if (!value)
          throw new RulesError(
            'TYPE_MISMATCH',
            `${node.pack}.${node.field} is not a single value.`,
          );
        return value;
      }
      case 'unary': {
        const v = this.evaluate(node.arg);
        if (node.op === 'not') return { t: 'boolean', v: !this.bool(v) };
        if (v.t === 'money') return money(-v.v);
        if (v.t === 'amount') return amount(neg(v.v));
        if (v.t === 'number') return num(neg(v.v));
        throw new RulesError('TYPE_MISMATCH', 'Cannot negate this value.');
      }
      case 'binary':
        return this.binary(node);
      case 'in': {
        const v = this.evaluate(node.value);
        for (const item of node.items)
          if (equal(v, this.evaluate(item))) return { t: 'boolean', v: true };
        return { t: 'boolean', v: false };
      }
      case 'call':
        return this.call(node);
    }
  }

  private bool(v: Value): boolean {
    if (v.t !== 'boolean') throw new RulesError('TYPE_MISMATCH', 'Expected true/false.');
    return v.v;
  }

  private binary(node: Extract<Node, { type: 'binary' }>): Value {
    const { op } = node;
    if (op === 'and' || op === 'or') {
      const l = this.bool(this.evaluate(node.left));
      if (op === 'and' ? !l : l) return { t: 'boolean', v: l };
      return { t: 'boolean', v: this.bool(this.evaluate(node.right)) };
    }
    const l = this.evaluate(node.left);
    const r = this.evaluate(node.right);
    switch (op) {
      case '==':
        return { t: 'boolean', v: equal(l, r) };
      case '!=':
        return { t: 'boolean', v: !equal(l, r) };
      case '<':
      case '<=':
      case '>':
      case '>=': {
        const c = order(l, r);
        const v = op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
        return { t: 'boolean', v };
      }
      default:
        return arithmetic(op, l, r);
    }
  }

  private call(node: Extract<Node, { type: 'call' }>): Value {
    const { name, args } = node;
    const arg = (i: number) => this.evaluate(args[i] as Node);
    switch (name) {
      case 'if': {
        const cond = this.bool(arg(0));
        if (this.current) this.current.note = cond ? 'then' : 'else';
        return cond ? arg(1) : arg(2);
      }
      case 'min':
      case 'max': {
        const values = args.map((_, i) => arg(i));
        let best = values[0] as Value;
        for (const v of values.slice(1)) {
          const c = cmp(toRat(v), toRat(best));
          if (name === 'min' ? c < 0 : c > 0) best = v;
        }
        return widen(best, values);
      }
      case 'clamp': {
        const [x, lo, hi] = [arg(0), arg(1), arg(2)];
        if (cmp(toRat(lo), toRat(hi)) > 0)
          throw new RulesError('INVALID_ARGUMENT', 'clamp(): low is greater than high.');
        const v = cmp(toRat(x), toRat(lo)) < 0 ? lo : cmp(toRat(x), toRat(hi)) > 0 ? hi : x;
        return widen(v, [x, lo, hi]);
      }
      case 'abs': {
        const v = arg(0);
        if (v.t === 'money') return money(v.v < 0n ? -v.v : v.v);
        return v.t === 'amount' ? amount(absR(v.v)) : num(absR(toRat(v)));
      }
      case 'round_rupee':
        return money(roundMoney(toRat(arg(0)), 100n, 'nearest'));
      case 'round_up_rupee':
        return money(roundMoney(toRat(arg(0)), 100n, 'up'));
      case 'round_down_rupee':
        return money(roundMoney(toRat(arg(0)), 100n, 'down'));
      case 'round_paise':
        return money(roundMoney(toRat(arg(0)), 1n, 'nearest'));
      case 'round_to': {
        const [x, step, mode] = [arg(0), arg(1), arg(2)];
        if (step.t !== 'money' || mode.t !== 'text')
          throw new RulesError('TYPE_MISMATCH', 'round_to(amount, step, mode).');
        if (!(ROUNDING_MODES as readonly string[]).includes(mode.v)) {
          throw new RulesError(
            'INVALID_ARGUMENT',
            'Rounding mode must be "nearest", "up" or "down".',
          );
        }
        return money(roundMoney(toRat(x), step.v, mode.v as RoundingMode));
      }
      case 'floor':
        return num(rational(roundToInteger(toRat(arg(0)), 'down')));
      case 'ceil':
        return num(rational(roundToInteger(toRat(arg(0)), 'up')));
      case 'round': {
        const x = toRat(arg(0));
        const places = toRat(arg(1));
        if (!isInteger(places) || places.n < 0n || places.n > 12n) {
          throw new RulesError(
            'INVALID_ARGUMENT',
            'round(): places must be a whole number from 0 to 12.',
          );
        }
        const scale = 10n ** places.n;
        return num(rational(roundToInteger(mul(x, rational(scale)), 'nearest'), scale));
      }
      case 'rupees':
        return amount(mul(toRat(arg(0)), HUNDRED));
      case 'slab': {
        const ref = args[0] as Extract<Node, { type: 'rule' }>;
        const table = this.rule(ref.pack, ref.field);
        if (table.kind !== 'slabs')
          throw new RulesError('TYPE_MISMATCH', `${ref.pack}.${ref.field} is not a slab table.`);
        return evaluateSlabs(table, toRat(arg(1)), parseDate(this.date).month);
      }
      case 'lookup': {
        const ref = args[0] as Extract<Node, { type: 'rule' }>;
        const table = this.rule(ref.pack, ref.field);
        if (table.kind !== 'lookup')
          throw new RulesError('TYPE_MISMATCH', `${ref.pack}.${ref.field} is not a lookup table.`);
        const keys = args.slice(1).map((_, i) => {
          const k = arg(i + 1);
          if (k.t !== 'text') throw new RulesError('TYPE_MISMATCH', 'Lookup keys are text.');
          return k.v;
        });
        return evaluateLookup(table, keys);
      }
      case 'date': {
        const v = arg(0);
        if (v.t !== 'text' || !isBusinessDate(v.v))
          throw new RulesError('INVALID_DATE', 'date() needs YYYY-MM-DD text.');
        return { t: 'date', v: v.v };
      }
      case 'year':
      case 'month':
      case 'day':
      case 'days_in_month': {
        const d = parseDate(dateOf(arg(0)));
        const n =
          name === 'year'
            ? d.year
            : name === 'month'
              ? d.month
              : name === 'day'
                ? d.day
                : daysInMonth(d.year, d.month);
        return num(rational(BigInt(n)));
      }
      case 'days_between':
        return num(rational(BigInt(toEpochDay(dateOf(arg(1))) - toEpochDay(dateOf(arg(0))))));
      default:
        throw new RulesError('TYPE_MISMATCH', `Unknown function "${name}".`);
    }
  }
}

function dateOf(v: Value): string {
  if (v.t !== 'date') throw new RulesError('TYPE_MISMATCH', 'Expected a date.');
  return v.v;
}

/** Keep the static type rules at runtime: a mix of money and amount is an amount. */
function widen(chosen: Value, all: readonly Value[]): Value {
  if (chosen.t === 'money' && all.some((v) => v.t === 'amount')) return amount(rational(chosen.v));
  if (chosen.t === 'number' && all.some((v) => v.t === 'number' && !v.pct)) return num(chosen.v);
  return chosen;
}

function equal(a: Value, b: Value): boolean {
  if (moneyLike(a) && moneyLike(b)) return eq(toRat(a), toRat(b));
  if (a.t === 'number' && b.t === 'number') return eq(a.v, b.v);
  if (a.t !== b.t) throw new RulesError('TYPE_MISMATCH', `Cannot compare ${a.t} with ${b.t}.`);
  return a.v === b.v;
}

function order(a: Value, b: Value): number {
  if (a.t === 'date' && b.t === 'date') return toEpochDay(a.v) - toEpochDay(b.v);
  if ((moneyLike(a) && moneyLike(b)) || (a.t === 'number' && b.t === 'number'))
    return cmp(toRat(a), toRat(b));
  throw new RulesError('TYPE_MISMATCH', `Cannot order ${a.t} and ${b.t}.`);
}

function arithmetic(op: '+' | '-' | '*' | '/', l: Value, r: Value): Value {
  switch (op) {
    case '+':
    case '-':
      if (l.t === 'money' && r.t === 'money') return money(op === '+' ? l.v + r.v : l.v - r.v);
      if (moneyLike(l) && moneyLike(r))
        return amount(op === '+' ? add(toRat(l), toRat(r)) : sub(toRat(l), toRat(r)));
      if (l.t === 'number' && r.t === 'number')
        return num(op === '+' ? add(l.v, r.v) : sub(l.v, r.v));
      break;
    case '*':
      if (l.t === 'number' && r.t === 'number') return num(mul(l.v, r.v));
      if ((moneyLike(l) && r.t === 'number') || (l.t === 'number' && moneyLike(r)))
        return amount(mul(toRat(l), toRat(r)));
      break;
    case '/':
      if (r.t === 'number' && (l.t === 'number' || moneyLike(l))) {
        const q = div(toRat(l), r.v);
        return l.t === 'number' ? num(q) : amount(q);
      }
      if (moneyLike(l) && moneyLike(r)) return num(div(toRat(l), toRat(r)));
      break;
  }
  throw new RulesError('TYPE_MISMATCH', `Cannot apply ${op} to ${l.t} and ${r.t}.`);
}

/** Evaluate a compiled formula. Deterministic: same inputs and rule versions → same result and steps. */
export function evaluateFormula(
  compiled: CompiledFormula,
  options: EvaluateOptions,
): EvaluationResult {
  const budget: Budget = { used: 0, max: compiled.limits.maxSteps };
  const evaluator = new Evaluator(
    compiled.source,
    options.date,
    bindVariables(compiled, options.variables),
    new Map(),
    options.rules,
    budget,
    options.explain ?? true,
  );
  const value = evaluator.evaluate(compiled.ast);
  return { value, steps: evaluator.steps, versionIds: [...evaluator.versionIds].sort() };
}

/** Plain-text explain lines, indented by depth, with the rule version used. */
export function formatExplain(steps: readonly ExplainStep[]): string[] {
  return steps.map((s) => {
    const rule = s.rule ? `  [${s.rule.pack}.${s.rule.field} @ ${s.rule.versionId}]` : '';
    const note = s.note ? `  (${s.note})` : '';
    return `${'  '.repeat(s.depth)}${s.text} = ${s.value}${note}${rule}`;
  });
}
