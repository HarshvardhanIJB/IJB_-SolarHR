import type { ComponentDefinition, FormulaType } from '../model';
import { ZERO } from '../rational';
import { money, num, type Value } from '../values';
import { FormulaError, diagnostic, type FormulaDiagnostic, type Node, type Span } from './ast';
import type { CheckEnv } from './checker';
import {
  Evaluator,
  bindVariables,
  buildCheckEnv,
  checkFormula,
  limitsOf,
  type Budget,
  type CompileOptions,
  type CompiledFormula,
  type EvaluateOptions,
  type ExplainStep,
  type FormulaEnvInput,
} from './formula';

export interface CompiledComponent {
  readonly name: string;
  readonly label?: string;
  readonly result: FormulaType;
  readonly formula: CompiledFormula;
  readonly eligibility?: CompiledFormula;
  /** Components this one reads (formula and eligibility). */
  readonly dependsOn: readonly string[];
}

export interface CompiledComponents {
  /** Evaluation order: dependencies first, otherwise definition order. */
  readonly order: readonly string[];
  readonly byName: ReadonlyMap<string, CompiledComponent>;
  readonly maxSteps: number;
}

export interface ComponentExplain {
  readonly name: string;
  readonly label?: string;
  readonly eligible: boolean;
  readonly eligibilitySteps: readonly ExplainStep[];
  readonly steps: readonly ExplainStep[];
  readonly value: Value;
}

export interface ComponentsResult {
  readonly values: ReadonlyMap<string, Value>;
  readonly explain: readonly ComponentExplain[];
  readonly versionIds: readonly string[];
}

function findRef(node: Node, name: string): Span | undefined {
  switch (node.type) {
    case 'ref':
      return node.name === name ? node.span : undefined;
    case 'unary':
      return findRef(node.arg, name);
    case 'binary':
      return findRef(node.left, name) ?? findRef(node.right, name);
    case 'in':
      return [node.value, ...node.items].map((n) => findRef(n, name)).find(Boolean);
    case 'call':
      return node.args.map((n) => findRef(n, name)).find(Boolean);
    default:
      return undefined;
  }
}

const tag = (
  d: FormulaDiagnostic,
  component: string,
  part: 'formula' | 'eligibility',
): FormulaDiagnostic => ({
  ...d,
  component,
  part,
});

/**
 * Validate a set of components: each formula and eligibility rule, duplicate names, names that
 * clash with context variables, and circular references (reported with the cycle path).
 */
export function checkComponents(
  definitions: readonly ComponentDefinition[],
  env: FormulaEnvInput,
  options: Omit<CompileOptions, 'result'> = {},
):
  | { ok: true; compiled: CompiledComponents; diagnostics: [] }
  | { ok: false; diagnostics: FormulaDiagnostic[] } {
  const limits = limitsOf(options.limits);
  const diagnostics: FormulaDiagnostic[] = [];
  const base = buildCheckEnv(env);
  if (definitions.length > limits.maxComponents) {
    return {
      ok: false,
      diagnostics: [
        diagnostic(
          '',
          'TOO_MANY_COMPONENTS',
          `At most ${limits.maxComponents} components are allowed.`,
          { start: 0, end: 0 },
          { max: limits.maxComponents },
        ),
      ],
    };
  }
  const types = new Map<string, FormulaType>();
  for (const def of definitions) {
    if (types.has(def.name)) {
      diagnostics.push(
        tag(
          diagnostic(
            def.formula,
            'DUPLICATE_NAME',
            `Component "${def.name}" is defined twice.`,
            { start: 0, end: 0 },
            { name: def.name },
          ),
          def.name,
          'formula',
        ),
      );
    } else if (base.variables.has(def.name)) {
      diagnostics.push(
        tag(
          diagnostic(
            def.formula,
            'NAME_CONFLICT',
            `Component "${def.name}" has the same name as a context variable.`,
            { start: 0, end: 0 },
            { name: def.name },
          ),
          def.name,
          'formula',
        ),
      );
    }
    types.set(def.name, def.result ?? 'money');
  }
  const checkEnv: CheckEnv = { variables: base.variables, components: types, packs: base.packs };
  const compiled = new Map<string, CompiledComponent>();
  for (const def of definitions) {
    if (compiled.has(def.name)) continue;
    const result = def.result ?? 'money';
    const formula = checkFormula(def.formula, checkEnv, { result, limits });
    if (!formula.ok)
      formula.diagnostics.forEach((d) => diagnostics.push(tag(d, def.name, 'formula')));
    let eligibility: CompiledFormula | undefined;
    if (def.eligibility !== undefined) {
      const e = checkFormula(def.eligibility, checkEnv, { result: 'boolean', limits });
      if (e.ok) eligibility = e.compiled;
      else e.diagnostics.forEach((d) => diagnostics.push(tag(d, def.name, 'eligibility')));
    }
    if (formula.ok) {
      const deps = new Set([
        ...formula.compiled.references.components,
        ...(eligibility?.references.components ?? []),
      ]);
      compiled.set(def.name, {
        name: def.name,
        ...(def.label !== undefined ? { label: def.label } : {}),
        result,
        formula: formula.compiled,
        ...(eligibility ? { eligibility } : {}),
        dependsOn: [...deps].sort(),
      });
    }
  }
  if (diagnostics.length > 0) return { ok: false, diagnostics };

  // Cycle detection (depth-first, reporting each cycle once with its path).
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (name: string): void => {
    state.set(name, 'visiting');
    stack.push(name);
    const component = compiled.get(name) as CompiledComponent;
    for (const dep of component.dependsOn) {
      const s = state.get(dep);
      if (s === 'visiting') {
        const cycle = [...stack.slice(stack.indexOf(dep)), dep];
        const span = findRef(component.formula.ast, dep) ??
          (component.eligibility && findRef(component.eligibility.ast, dep)) ?? {
            start: 0,
            end: 0,
          };
        const inFormula = findRef(component.formula.ast, dep) !== undefined;
        const source = inFormula ? component.formula.source : (component.eligibility?.source ?? '');
        diagnostics.push(
          tag(
            diagnostic(source, 'CYCLE', `Circular reference: ${cycle.join(' → ')}.`, span, {
              cycle: cycle.join(' → '),
            }),
            name,
            inFormula ? 'formula' : 'eligibility',
          ),
        );
      } else if (s === undefined) visit(dep);
    }
    stack.pop();
    state.set(name, 'done');
  };
  for (const def of definitions) if (!state.has(def.name)) visit(def.name);
  if (diagnostics.length > 0) return { ok: false, diagnostics };

  // Topological order, stable by definition order.
  const order: string[] = [];
  const placed = new Set<string>();
  const names = definitions.map((d) => d.name);
  while (order.length < names.length) {
    const next = names.find(
      (n) =>
        !placed.has(n) &&
        (compiled.get(n) as CompiledComponent).dependsOn.every((d) => placed.has(d)),
    );
    if (next === undefined) break; // unreachable: cycles were rejected above
    order.push(next);
    placed.add(next);
  }
  return {
    ok: true,
    diagnostics: [],
    compiled: { order, byName: compiled, maxSteps: limits.maxSteps },
  };
}

export function compileComponents(
  definitions: readonly ComponentDefinition[],
  env: FormulaEnvInput,
  options: Omit<CompileOptions, 'result'> = {},
): CompiledComponents {
  const result = checkComponents(definitions, env, options);
  if (!result.ok) throw new FormulaError(result.diagnostics);
  return result.compiled;
}

function zeroOf(type: FormulaType): Value {
  if (type === 'money') return money(0n);
  if (type === 'number') return num(ZERO);
  return { t: 'boolean', v: false };
}

/** Evaluate every component in dependency order; one shared step budget for the whole set. */
export function evaluateComponents(
  compiled: CompiledComponents,
  options: EvaluateOptions,
): ComponentsResult {
  const budget: Budget = { used: 0, max: compiled.maxSteps };
  const values = new Map<string, Value>();
  const explain: ComponentExplain[] = [];
  const versionIds = new Set<string>();
  const explainOn = options.explain ?? true;
  for (const name of compiled.order) {
    const component = compiled.byName.get(name) as CompiledComponent;
    const run = (formula: CompiledFormula) => {
      const evaluator = new Evaluator(
        formula.source,
        options.date,
        bindVariables(formula, options.variables),
        values,
        options.rules,
        budget,
        explainOn,
      );
      const value = evaluator.evaluate(formula.ast);
      evaluator.versionIds.forEach((id) => versionIds.add(id));
      return { value, steps: evaluator.steps };
    };
    let eligible = true;
    let eligibilitySteps: readonly ExplainStep[] = [];
    if (component.eligibility) {
      const e = run(component.eligibility);
      eligible = e.value.t === 'boolean' && e.value.v;
      eligibilitySteps = e.steps;
    }
    const outcome = eligible
      ? run(component.formula)
      : { value: zeroOf(component.result), steps: [] };
    values.set(name, outcome.value);
    explain.push({
      name,
      ...(component.label !== undefined ? { label: component.label } : {}),
      eligible,
      eligibilitySteps,
      steps: outcome.steps,
      value: outcome.value,
    });
  }
  return { values, explain, versionIds: [...versionIds].sort() };
}
