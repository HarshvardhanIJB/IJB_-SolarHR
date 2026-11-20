import { type ScopedSession } from '@solarhr/core';
import {
  checkComponents,
  checkFormula,
  compileFormula,
  evaluateComponents,
  evaluateFormula,
  formatExplain,
  formatValue,
  parseDecimal,
  ruleAccess,
  RulesError,
  type ComponentDefinition,
  type FormulaType,
  type InputValue,
  type Scope,
} from '@solarhr/rules';
import { RuleRefusedError, type FieldIssue } from './errors';
import { rulesPermissions as p } from './permissions';
import { basePack } from './read';
import { requirePermission, ruleRepository } from './repository';

/*
 * The formula test panel: given a formula or components field and sample inputs, run the
 * engine's checker and evaluator against the live rules and return the result with explain
 * steps, or the diagnostics with line and column. Read-only: nothing is stored.
 */

export interface FormulaTestInput {
  packKey: string;
  field: string;
  /** The text being edited (formula fields). */
  source?: string | undefined;
  /** The components being edited (components fields). */
  components?: ComponentDefinition[] | undefined;
  /** Sample inputs by variable name: money in rupees ("1500.50"), numbers as decimals, booleans, text, dates. */
  inputs: Record<string, string | number | boolean>;
  date: string;
  scope: Scope;
}

export interface TestStep {
  depth: number;
  text: string;
  value: string;
  note?: string;
  rule?: string;
}

export type FormulaTestResult =
  | {
      ok: true;
      kind: 'formula';
      value: string;
      steps: TestStep[];
      lines: string[];
      versionIds: string[];
    }
  | {
      ok: true;
      kind: 'components';
      components: {
        name: string;
        label: string | null;
        eligible: boolean;
        value: string;
        steps: TestStep[];
      }[];
      versionIds: string[];
    }
  | { ok: false; issues: FieldIssue[] };

const toSteps = (
  steps: readonly {
    depth: number;
    text: string;
    value: string;
    note?: string;
    rule?: { pack: string; field: string; versionId: string };
  }[],
): TestStep[] =>
  steps.map((x) => ({
    depth: x.depth,
    text: x.text,
    value: x.value,
    ...(x.note ? { note: x.note } : {}),
    ...(x.rule ? { rule: `${x.rule.pack}.${x.rule.field} @ ${x.rule.versionId}` } : {}),
  }));

/** Sample inputs typed by the declared variables: money from rupees to paise, no floats. */
function toInputs(
  variables: readonly { name: string; type: FormulaType }[],
  raw: Record<string, string | number | boolean>,
): { inputs: Record<string, InputValue>; issues: FieldIssue[] } {
  const inputs: Record<string, InputValue> = {};
  const issues: FieldIssue[] = [];
  for (const v of variables) {
    const given = raw[v.name];
    if (given === undefined || given === '') continue; // reported by the engine as a missing variable
    const text = String(given).trim();
    const bad = (message: string) =>
      issues.push({ field: `input.${v.name}`, code: 'input', message, params: { name: v.name } });
    switch (v.type) {
      case 'money': {
        const m = /^(-?)(\d{1,15})(?:\.(\d{1,2}))?$/.exec(text.replace(/,/g, ''));
        if (!m) {
          bad('Enter an amount in rupees with at most two decimals.');
          break;
        }
        const paise = BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0') || '0');
        inputs[v.name] = m[1] ? -paise : paise;
        break;
      }
      case 'number':
        try {
          inputs[v.name] = parseDecimal(text);
        } catch {
          bad('Enter a number.');
        }
        break;
      case 'boolean':
        if (text === 'true' || text === 'false') inputs[v.name] = text === 'true';
        else bad('Enter true or false.');
        break;
      case 'text':
      case 'date':
        inputs[v.name] = text;
        break;
    }
  }
  return { inputs, issues };
}

export async function testFormula(
  s: ScopedSession,
  input: FormulaTestInput,
): Promise<FormulaTestResult> {
  requirePermission(s, p['rules.pack.read']);
  const pack = await basePack(s, input.packKey);
  const spec = pack.fields.find((f) => f.name === input.field);
  if (!spec || (spec.kind !== 'formula' && spec.kind !== 'components'))
    throw new RuleRefusedError('errors.rules.notAFormula');
  const book = await ruleRepository(s).loadRuleBook();
  const env = book.formulaEnv(spec.variables);
  const diagnostics = (
    list: readonly {
      code: string;
      message: string;
      line: number;
      column: number;
      params: Readonly<Record<string, string | number>>;
      component?: string;
      part?: string;
    }[],
  ): FieldIssue[] =>
    list.map((d) => ({
      field: input.field,
      code: `formula.${d.code}`,
      message: d.message,
      line: d.line,
      column: d.column,
      params: { ...d.params },
      ...(d.component ? { path: `components.${d.component}.${d.part ?? 'formula'}` } : {}),
    }));
  const typed = toInputs(spec.variables, input.inputs);
  const rules = ruleAccess(book, { date: input.date, scope: input.scope });
  try {
    if (spec.kind === 'formula') {
      const checked = checkFormula(input.source ?? '', env, { result: spec.result });
      if (!checked.ok) return { ok: false, issues: diagnostics(checked.diagnostics) };
      if (typed.issues.length > 0) return { ok: false, issues: typed.issues };
      const compiled = compileFormula(input.source ?? '', env, { result: spec.result });
      const result = evaluateFormula(compiled, {
        date: input.date,
        variables: typed.inputs,
        rules,
      });
      return {
        ok: true,
        kind: 'formula',
        value: formatValue(result.value),
        steps: toSteps(result.steps),
        lines: formatExplain(result.steps),
        versionIds: [...result.versionIds],
      };
    }
    const checked = checkComponents(input.components ?? [], env);
    if (!checked.ok) return { ok: false, issues: diagnostics(checked.diagnostics) };
    if (typed.issues.length > 0) return { ok: false, issues: typed.issues };
    const result = evaluateComponents(checked.compiled, {
      date: input.date,
      variables: typed.inputs,
      rules,
    });
    return {
      ok: true,
      kind: 'components',
      components: result.explain.map((c) => ({
        name: c.name,
        label: c.label ?? null,
        eligible: c.eligible,
        value: formatValue(c.value),
        steps: toSteps(c.steps),
      })),
      versionIds: [...result.versionIds],
    };
  } catch (error) {
    // A run-time problem (missing variable, no rule for the date, division by zero) is shown on the field.
    if (error instanceof RulesError) {
      const at = error as RulesError & { line?: number; column?: number };
      return {
        ok: false,
        issues: [
          {
            field: input.field,
            code: `run.${error.code}`,
            message: error.message,
            ...(at.line ? { line: at.line } : {}),
            ...(at.column ? { column: at.column } : {}),
            params: Object.fromEntries(
              Object.entries(error.details).filter(
                ([, v]) => typeof v === 'string' || typeof v === 'number',
              ),
            ) as Record<string, string | number>,
          },
        ],
      };
    }
    throw error;
  }
}
