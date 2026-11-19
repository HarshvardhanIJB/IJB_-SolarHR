import { isBusinessDate } from '../dates';
import type { FieldSpec, FormulaType, PackDefinition } from '../model';
import { ROUNDING_MODES } from '../rational';
import {
  diagnostic,
  type FormulaDiagnostic,
  type FormulaErrorCode,
  type Node,
  type Span,
} from './ast';

/**
 * Static types. `amount` is fractional paise (from multiplying or dividing money) and must be
 * rounded with a rounding function before it can be a money result. `slabs`/`lookup` are rule
 * tables, usable only as the first argument of slab()/lookup().
 */
export type StaticType =
  'money' | 'amount' | 'number' | 'boolean' | 'text' | 'date' | 'slabs' | 'lookup' | 'error';

export interface CheckEnv {
  readonly variables: ReadonlyMap<string, FormulaType>;
  readonly components: ReadonlyMap<string, FormulaType>;
  readonly packs: ReadonlyMap<string, PackDefinition>;
}

export interface References {
  readonly components: ReadonlySet<string>;
  readonly variables: ReadonlySet<string>;
  /** `pack.field` pairs. */
  readonly rules: ReadonlySet<string>;
}

/** Function names and one-line signatures (for docs and the UI's formula help). */
export const FUNCTIONS: Readonly<Record<string, string>> = Object.freeze({
  if: 'if(condition, then, else) — only the chosen branch is evaluated',
  min: 'min(a, b, …) — smallest of two or more numbers or amounts',
  max: 'max(a, b, …) — largest of two or more numbers or amounts',
  clamp: 'clamp(x, low, high) — x limited to low..high',
  abs: 'abs(x) — absolute value',
  round_rupee: 'round_rupee(amount) → money, nearest rupee (halves away from zero)',
  round_up_rupee: 'round_up_rupee(amount) → money, up to the next rupee',
  round_down_rupee: 'round_down_rupee(amount) → money, down to the rupee',
  round_paise: 'round_paise(amount) → money, nearest paisa (halves away from zero)',
  round_to: 'round_to(amount, step, "nearest"|"up"|"down") → money, multiple of step (money)',
  floor: 'floor(number) → number, down to an integer',
  ceil: 'ceil(number) → number, up to an integer',
  round: 'round(number, places) → number, nearest with 0–12 decimal places',
  rupees: 'rupees(number) → amount, a number of rupees as money',
  slab: 'slab(pack.slabs_field, basis) → value from a slab table (month overrides use the evaluation date)',
  lookup: 'lookup(pack.lookup_field, key, …) → value from a lookup table',
  date: 'date("YYYY-MM-DD") → date',
  year: 'year(date) → number',
  month: 'month(date) → number 1–12',
  day: 'day(date) → number 1–31',
  days_in_month: 'days_in_month(date) → number',
  days_between: 'days_between(from, to) → number of days from `from` to `to`',
});

const isMoneyLike = (t: StaticType) => t === 'money' || t === 'amount';
const isNumeric = (t: StaticType) => isMoneyLike(t) || t === 'number';

/** Common type of two branches/arguments, or null. Money and amount unify to amount. */
export function unify(a: StaticType, b: StaticType): StaticType | null {
  if (a === b) return a;
  if (isMoneyLike(a) && isMoneyLike(b)) return 'amount';
  return null;
}

export function fieldStaticType(spec: FieldSpec): StaticType | null {
  switch (spec.kind) {
    case 'money':
      return 'money';
    case 'rate':
    case 'count':
      return 'number';
    case 'date':
    case 'text':
    case 'boolean':
      return spec.kind;
    case 'slabs':
      return 'slabs';
    case 'lookup':
      return 'lookup';
    default:
      return null;
  }
}

function lookupResultType(spec: Extract<FieldSpec, { kind: 'lookup' }>): StaticType {
  return spec.result === 'rate' || spec.result === 'count' ? 'number' : spec.result;
}

export class Checker {
  readonly diagnostics: FormulaDiagnostic[] = [];
  private readonly components = new Set<string>();
  private readonly variables = new Set<string>();
  private readonly rules = new Set<string>();

  constructor(
    private readonly source: string,
    private readonly env: CheckEnv,
  ) {}

  references(): References {
    return { components: this.components, variables: this.variables, rules: this.rules };
  }

  private fail(
    code: FormulaErrorCode,
    message: string,
    span: Span,
    params: Record<string, string | number> = {},
  ): 'error' {
    this.diagnostics.push(diagnostic(this.source, code, message, span, params));
    return 'error';
  }

  private mismatch(span: Span, expected: string, found: StaticType): 'error' {
    return this.fail(
      'TYPE_MISMATCH',
      `Expected ${expected} but this is ${describe(found)}.`,
      span,
      {
        expected,
        found,
      },
    );
  }

  check(node: Node): StaticType {
    switch (node.type) {
      case 'number':
        return 'number';
      case 'money':
        return 'money';
      case 'text':
        return 'text';
      case 'boolean':
        return 'boolean';
      case 'ref': {
        const component = this.env.components.get(node.name);
        if (component) {
          this.components.add(node.name);
          return component;
        }
        const variable = this.env.variables.get(node.name);
        if (variable) {
          this.variables.add(node.name);
          return variable;
        }
        if (Object.prototype.hasOwnProperty.call(FUNCTIONS, node.name)) {
          return this.fail(
            'SYNTAX',
            `${node.name} is a function; call it with parentheses.`,
            node.span,
            { name: node.name },
          );
        }
        return this.fail('UNKNOWN_REFERENCE', `Unknown name "${node.name}".`, node.span, {
          name: node.name,
        });
      }
      case 'rule': {
        const pack = this.env.packs.get(node.pack);
        if (!pack)
          return this.fail('UNKNOWN_PACK', `Unknown rule pack "${node.pack}".`, node.span, {
            pack: node.pack,
          });
        const spec = pack.fields.find((f) => f.name === node.field);
        if (!spec) {
          return this.fail(
            'UNKNOWN_FIELD',
            `Rule pack "${node.pack}" has no field "${node.field}".`,
            node.span,
            {
              pack: node.pack,
              field: node.field,
            },
          );
        }
        const type = fieldStaticType(spec);
        if (!type) {
          return this.fail(
            'TYPE_MISMATCH',
            `${spec.kind} fields cannot be used inside a formula.`,
            node.span,
            {
              kind: spec.kind,
            },
          );
        }
        this.rules.add(`${node.pack}.${node.field}`);
        return type;
      }
      case 'unary': {
        const t = this.value(node.arg);
        if (t === 'error') return t;
        if (node.op === 'not')
          return t === 'boolean' ? t : this.mismatch(node.arg.span, 'true/false', t);
        return isNumeric(t) ? t : this.mismatch(node.arg.span, 'a number or money', t);
      }
      case 'binary':
        return this.binary(node);
      case 'in': {
        const t = this.value(node.value);
        let ok = t !== 'error';
        if (ok && t === 'boolean') {
          this.mismatch(node.value.span, 'text, a number, money or a date', t);
          ok = false;
        }
        for (const item of node.items) {
          const it = this.value(item);
          if (ok && it !== 'error' && !unify(t, it)) {
            this.mismatch(item.span, describe(t), it);
            ok = false;
          }
        }
        return ok ? 'boolean' : 'error';
      }
      case 'call':
        return this.call(node);
    }
  }

  /** Checks a node used as a value (tables are not values). */
  private value(node: Node): StaticType {
    const t = this.check(node);
    if (t === 'slabs' || t === 'lookup') {
      return this.fail(
        'TYPE_MISMATCH',
        `A ${t === 'slabs' ? 'slab' : 'lookup'} table must be used with ${t === 'slabs' ? 'slab' : 'lookup'}(…).`,
        node.span,
      );
    }
    return t;
  }

  private binary(node: Extract<Node, { type: 'binary' }>): StaticType {
    const l = this.value(node.left);
    const r = this.value(node.right);
    if (l === 'error' || r === 'error') return 'error';
    switch (node.op) {
      case 'and':
      case 'or':
        if (l !== 'boolean') return this.mismatch(node.left.span, 'true/false', l);
        if (r !== 'boolean') return this.mismatch(node.right.span, 'true/false', r);
        return 'boolean';
      case '==':
      case '!=':
        return unify(l, r) ? 'boolean' : this.mismatch(node.right.span, describe(l), r);
      case '<':
      case '<=':
      case '>':
      case '>=':
        if (!(isNumeric(l) || l === 'date'))
          return this.mismatch(node.left.span, 'a number, money or a date', l);
        return unify(l, r) ? 'boolean' : this.mismatch(node.right.span, describe(l), r);
      case '+':
      case '-': {
        if (!isNumeric(l)) return this.mismatch(node.left.span, 'a number or money', l);
        const t = unify(l, r);
        if (!t) {
          return this.fail(
            'TYPE_MISMATCH',
            `Cannot ${node.op === '+' ? 'add' : 'subtract'} ${describe(r)} and ${describe(l)}. Multiply a number by money to get money.`,
            node.span,
            { left: l, right: r },
          );
        }
        return t;
      }
      case '*':
        if (l === 'number' && r === 'number') return 'number';
        if ((isMoneyLike(l) && r === 'number') || (l === 'number' && isMoneyLike(r)))
          return 'amount';
        return this.fail(
          'TYPE_MISMATCH',
          `Cannot multiply ${describe(l)} by ${describe(r)}.`,
          node.span,
          { left: l, right: r },
        );
      case '/':
        if (l === 'number' && r === 'number') return 'number';
        if (isMoneyLike(l) && r === 'number') return 'amount';
        if (isMoneyLike(l) && isMoneyLike(r)) return 'number';
        return this.fail(
          'TYPE_MISMATCH',
          `Cannot divide ${describe(l)} by ${describe(r)}.`,
          node.span,
          { left: l, right: r },
        );
    }
  }

  private arity(node: Extract<Node, { type: 'call' }>, min: number, max = min): boolean {
    const n = node.args.length;
    if (n < min || n > max) {
      const expected =
        min === max ? `${min}` : max === Infinity ? `at least ${min}` : `${min}–${max}`;
      this.fail(
        'ARGUMENT_COUNT',
        `${node.name}() takes ${expected} argument${min === 1 && max === 1 ? '' : 's'}, not ${n}.`,
        node.span,
        {
          name: node.name,
          expected,
          found: n,
        },
      );
      return false;
    }
    return true;
  }

  private call(node: Extract<Node, { type: 'call' }>): StaticType {
    const { name, args } = node;
    if (!Object.prototype.hasOwnProperty.call(FUNCTIONS, name)) {
      return this.fail('UNKNOWN_FUNCTION', `Unknown function "${name}".`, node.nameSpan, { name });
    }
    if (name === 'slab' || name === 'lookup') return this.table(node);
    if (name === 'date') {
      if (!this.arity(node, 1)) return 'error';
      const arg = args[0] as Node;
      if (arg.type === 'text') {
        return isBusinessDate(arg.value)
          ? 'date'
          : this.fail(
              'INVALID_ARGUMENT',
              `"${arg.value}" is not a valid YYYY-MM-DD date.`,
              arg.span,
            );
      }
      const t = this.value(arg);
      return t === 'error' ? t : t === 'text' ? 'date' : this.mismatch(arg.span, 'text', t);
    }
    const types = args.map((a) => this.value(a));
    if (types.includes('error')) {
      // Still validate the argument count so the user sees it.
      this.arityOnly(node);
      return 'error';
    }
    const t = (i: number) => types[i] as StaticType;
    const span = (i: number) => (args[i] as Node).span;
    switch (name) {
      case 'if': {
        if (!this.arity(node, 3)) return 'error';
        if (t(0) !== 'boolean') return this.mismatch(span(0), 'true/false', t(0));
        return unify(t(1), t(2)) ?? this.mismatch(span(2), describe(t(1)), t(2));
      }
      case 'min':
      case 'max':
      case 'clamp': {
        if (name === 'clamp' ? !this.arity(node, 3) : !this.arity(node, 2, Infinity))
          return 'error';
        let acc: StaticType = t(0);
        if (!isNumeric(acc)) return this.mismatch(span(0), 'a number or money', acc);
        for (let i = 1; i < types.length; i++) {
          const u = unify(acc, t(i));
          if (!u) return this.mismatch(span(i), describe(acc), t(i));
          acc = u;
        }
        return acc;
      }
      case 'abs':
        if (!this.arity(node, 1)) return 'error';
        return isNumeric(t(0)) ? t(0) : this.mismatch(span(0), 'a number or money', t(0));
      case 'round_rupee':
      case 'round_up_rupee':
      case 'round_down_rupee':
      case 'round_paise':
        if (!this.arity(node, 1)) return 'error';
        return isMoneyLike(t(0)) ? 'money' : this.mismatch(span(0), 'money', t(0));
      case 'round_to': {
        if (!this.arity(node, 3)) return 'error';
        if (!isMoneyLike(t(0))) return this.mismatch(span(0), 'money', t(0));
        if (t(1) !== 'money') return this.mismatch(span(1), 'money (the step, such as ₹10)', t(1));
        if (t(2) !== 'text') return this.mismatch(span(2), 'text', t(2));
        const mode = args[2] as Node;
        if (mode.type === 'text' && !(ROUNDING_MODES as readonly string[]).includes(mode.value)) {
          return this.fail(
            'INVALID_ARGUMENT',
            'Rounding mode must be "nearest", "up" or "down".',
            mode.span,
          );
        }
        return 'money';
      }
      case 'floor':
      case 'ceil':
        if (!this.arity(node, 1)) return 'error';
        return t(0) === 'number'
          ? 'number'
          : this.mismatch(span(0), 'a number (use a rounding function for money)', t(0));
      case 'round': {
        if (!this.arity(node, 2)) return 'error';
        if (t(0) !== 'number')
          return this.mismatch(span(0), 'a number (use a rounding function for money)', t(0));
        if (t(1) !== 'number') return this.mismatch(span(1), 'a number of decimal places', t(1));
        return 'number';
      }
      case 'rupees':
        if (!this.arity(node, 1)) return 'error';
        return t(0) === 'number' ? 'amount' : this.mismatch(span(0), 'a number', t(0));
      case 'year':
      case 'month':
      case 'day':
      case 'days_in_month':
        if (!this.arity(node, 1)) return 'error';
        return t(0) === 'date' ? 'number' : this.mismatch(span(0), 'a date', t(0));
      case 'days_between':
        if (!this.arity(node, 2)) return 'error';
        if (t(0) !== 'date') return this.mismatch(span(0), 'a date', t(0));
        return t(1) === 'date' ? 'number' : this.mismatch(span(1), 'a date', t(1));
      default:
        return this.fail('UNKNOWN_FUNCTION', `Unknown function "${name}".`, node.nameSpan, {
          name,
        });
    }
  }

  private arityOnly(node: Extract<Node, { type: 'call' }>): void {
    const fixed: Record<string, number> = {
      if: 3,
      clamp: 3,
      abs: 1,
      round_to: 3,
      round: 2,
      days_between: 2,
    };
    const n = fixed[node.name];
    if (n !== undefined && node.args.length !== n) this.arity(node, n);
  }

  private table(node: Extract<Node, { type: 'call' }>): StaticType {
    const [ref, ...rest] = node.args;
    const isSlab = node.name === 'slab';
    if (!ref) {
      this.arity(node, 2, isSlab ? 2 : Infinity);
      return 'error';
    }
    if (ref.type !== 'rule') {
      rest.forEach((a) => this.value(a));
      return this.fail(
        'TYPE_MISMATCH',
        `The first argument of ${node.name}() must be a rule table such as pack.field.`,
        ref.span,
      );
    }
    const kind = this.check(ref);
    rest.forEach((a) => this.value(a));
    if (kind === 'error') return 'error';
    const pack = this.env.packs.get(ref.pack) as PackDefinition;
    const spec = pack.fields.find((f) => f.name === ref.field) as FieldSpec;
    if (isSlab) {
      if (spec.kind !== 'slabs') return this.mismatch(ref.span, 'a slab table', kind);
      if (!this.arity(node, 2)) return 'error';
      const basis = this.value(node.args[1] as Node);
      if (basis === 'error') return 'error';
      const wanted = spec.basis === 'money' ? 'money' : 'a number';
      if (spec.basis === 'money' ? !isMoneyLike(basis) : basis !== 'number') {
        return this.mismatch((node.args[1] as Node).span, wanted, basis);
      }
      if (spec.mode === 'progressive') return spec.basis === 'money' ? 'amount' : 'number';
      return spec.result === 'money' ? 'money' : 'number';
    }
    if (spec.kind !== 'lookup') return this.mismatch(ref.span, 'a lookup table', kind);
    if (!this.arity(node, 1 + spec.dimensions.length)) return 'error';
    for (const arg of rest) {
      const t = this.value(arg);
      if (t !== 'error' && t !== 'text') return this.mismatch(arg.span, 'text (a lookup key)', t);
    }
    return lookupResultType(spec);
  }
}

export function describe(t: StaticType): string {
  switch (t) {
    case 'money':
      return 'money';
    case 'amount':
      return 'an unrounded amount';
    case 'number':
      return 'a number';
    case 'boolean':
      return 'true/false';
    case 'text':
      return 'text';
    case 'date':
      return 'a date';
    case 'slabs':
      return 'a slab table';
    case 'lookup':
      return 'a lookup table';
    case 'error':
      return 'invalid';
  }
}
