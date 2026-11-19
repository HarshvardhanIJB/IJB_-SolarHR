/**
 * Evaluation context for one period of one employee: resolves packs through a recording session
 * (so the result can be pinned), compiles formulas once, and evaluates pack fields, the salary
 * structure and the policy formulas with explain output.
 */
import {
  compileComponents,
  compileFormula,
  evaluateComponents,
  evaluateFormula,
  type BusinessDate,
  type CompiledComponents,
  type CompiledFormula,
  type ComponentDefinition,
  type ComponentExplain,
  type ExplainStep,
  type FieldSpec,
  type FormulaType,
  type InputValue,
  type Resolution,
  type RuleBook,
  type RuleSession,
  type Scope,
  type Value,
  type VariableDeclaration,
} from '@solarhr/rules';

export interface ComponentsOutcome {
  readonly values: ReadonlyMap<string, Value>;
  readonly explain: readonly ComponentExplain[];
  readonly compiled: CompiledComponents;
  readonly versionIds: readonly string[];
}

export interface FormulaOutcome {
  readonly value: Value;
  readonly steps: readonly ExplainStep[];
  readonly versionIds: readonly string[];
}

export class RuleContext {
  readonly session: RuleSession;
  private readonly compiledComponents = new Map<string, CompiledComponents>();
  private readonly compiledFormulas = new Map<string, CompiledFormula>();

  /**
   * @param definitions book whose pack definitions are used to compile formulas
   * @param resolver    book that picks versions (the live book, or a pinned one for replay)
   */
  constructor(
    readonly definitions: RuleBook,
    resolver: RuleBook,
    readonly scope: Scope,
  ) {
    this.session = resolver.session();
  }

  resolve(packKey: string, date: BusinessDate): Resolution {
    return this.session.resolve(packKey, { date, scope: this.scope });
  }

  spec(packKey: string, field: string): FieldSpec {
    const spec = this.definitions.pack(packKey).fields.find((f) => f.name === field);
    if (!spec) throw new Error(`Pack "${packKey}" has no field "${field}".`);
    return spec;
  }

  /** Declared variables of a formula or components field. */
  variables(packKey: string, field: string): readonly VariableDeclaration[] {
    const spec = this.spec(packKey, field);
    return spec.kind === 'formula' || spec.kind === 'components' ? spec.variables : [];
  }

  /** Evaluate a components field of a pack at a date. */
  components(
    packKey: string,
    field: string,
    date: BusinessDate,
    variables: Readonly<Record<string, InputValue>>,
  ): ComponentsOutcome {
    const resolution = this.resolve(packKey, date);
    const key = `${packKey}.${field}@${resolution.versionId}`;
    let compiled = this.compiledComponents.get(key);
    if (!compiled) {
      compiled = compileComponents(
        resolution.components(field).components,
        this.definitions.formulaEnv(this.variables(packKey, field)),
      );
      this.compiledComponents.set(key, compiled);
    }
    const result = evaluateComponents(compiled, {
      date,
      variables,
      rules: this.session.rules({ date, scope: this.scope }),
    });
    return {
      values: result.values,
      explain: result.explain,
      compiled,
      versionIds: uniq([...resolution.versionIds, ...result.versionIds]),
    };
  }

  /** Evaluate a formula field of a pack at a date. */
  formula(
    packKey: string,
    field: string,
    date: BusinessDate,
    variables: Readonly<Record<string, InputValue>>,
  ): FormulaOutcome {
    const resolution = this.resolve(packKey, date);
    const spec = this.spec(packKey, field);
    const key = `${packKey}.${field}@${resolution.versionId}`;
    let compiled = this.compiledFormulas.get(key);
    if (!compiled) {
      compiled = compileFormula(
        resolution.formula(field).source,
        this.definitions.formulaEnv(this.variables(packKey, field)),
        { result: spec.kind === 'formula' ? spec.result : 'any' },
      );
      this.compiledFormulas.set(key, compiled);
    }
    const result = evaluateFormula(compiled, {
      date,
      variables,
      rules: this.session.rules({ date, scope: this.scope }),
    });
    return {
      value: result.value,
      steps: result.steps,
      versionIds: uniq([...resolution.versionIds, ...result.versionIds]),
    };
  }

  /** Evaluate a policy formula (company data, not a pack). */
  policyFormula(
    source: string,
    declared: Readonly<Record<string, FormulaType>>,
    result: FormulaType,
    date: BusinessDate,
    variables: Readonly<Record<string, InputValue>>,
  ): FormulaOutcome {
    const key = JSON.stringify([source, declared, result]);
    let compiled = this.compiledFormulas.get(key);
    if (!compiled) {
      compiled = compileFormula(source, this.definitions.formulaEnv(declared), { result });
      this.compiledFormulas.set(key, compiled);
    }
    const out = evaluateFormula(compiled, {
      date,
      variables,
      rules: this.session.rules({ date, scope: this.scope }),
    });
    return { value: out.value, steps: out.steps, versionIds: out.versionIds };
  }

  /** Compile the employee's salary structure (cached by its text). */
  compileStructure(
    definitions: readonly ComponentDefinition[],
    declared: Readonly<Record<string, FormulaType>>,
  ): CompiledComponents {
    const key = JSON.stringify([definitions, declared]);
    let compiled = this.compiledComponents.get(key);
    if (!compiled) {
      compiled = compileComponents(definitions, this.definitions.formulaEnv(declared));
      this.compiledComponents.set(key, compiled);
    }
    return compiled;
  }

  evaluateStructure(
    compiled: CompiledComponents,
    date: BusinessDate,
    variables: Readonly<Record<string, InputValue>>,
  ): ComponentsOutcome {
    const result = evaluateComponents(compiled, {
      date,
      variables,
      rules: this.session.rules({ date, scope: this.scope }),
    });
    return {
      values: result.values,
      explain: result.explain,
      compiled,
      versionIds: result.versionIds,
    };
  }
}

export function uniq(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort();
}

/** Money value of a formula result (0 for false / non-money results that are disabled). */
export function moneyOf(value: Value | undefined): bigint {
  if (!value) return 0n;
  if (value.t === 'money') return value.v;
  throw new TypeError(`Expected money, got ${value.t}.`);
}

/** Explain entries of `name` and every component it depends on, dependencies first. */
export function explainWithDependencies(
  outcome: ComponentsOutcome,
  name: string,
): ComponentExplain[] {
  const wanted = new Set<string>();
  const visit = (n: string) => {
    if (wanted.has(n)) return;
    wanted.add(n);
    outcome.compiled.byName.get(n)?.dependsOn.forEach(visit);
  };
  visit(name);
  return outcome.explain.filter((e) => wanted.has(e.name));
}
