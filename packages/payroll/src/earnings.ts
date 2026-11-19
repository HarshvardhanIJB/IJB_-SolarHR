/**
 * Earnings: the salary structure evaluated for each salary version in force in the window, then
 * prorated by the policy formula; plus one-off earnings. Produces the wage categories that feed
 * `wages_definition.bases` and the figures the tax calculator needs.
 */
import { FormulaError, RulesError, eq, type FormulaType, type InputValue } from '@solarhr/rules';
import type { RuleContext } from './context';
import { explainWithDependencies } from './context';
import type { PeriodInput, SalaryVersion } from './input';
import { PayrollAbort, issue } from './issues';
import { componentBlocks, type DraftLine } from './lines';
import type { ExplainBlock } from './output';
import { prorate } from './policy';
import { daysText, segmentPayable, type Days, type SalarySegment } from './time';

export interface Earnings {
  readonly lines: DraftLine[];
  /** Amount per wage category this period (structure and one-offs, before arrears). */
  readonly categories: Record<string, bigint>;
  readonly recurringTaxable: bigint;
  readonly oneOffTaxable: bigint;
  /** Taxable structure pay for a full month under the latest salary version (projection). */
  readonly fullMonthRecurringTaxable: bigint;
  /** All structure pay for a full month under the latest salary version (minimum-wage check). */
  readonly fullMonthGross: bigint;
  /** Taxable structure pay this period by wage category (tax calculator, WP-35). */
  readonly taxableCategories: Record<string, bigint>;
  /** Taxable structure pay for a full month under the latest version, by wage category. */
  readonly fullMonthTaxableCategories: Record<string, bigint>;
}

function declared(version: SalaryVersion): Record<string, FormulaType> {
  const out: Record<string, FormulaType> = {};
  for (const [name, v] of Object.entries(version.variables)) out[name] = v.type;
  return out;
}

function values(version: SalaryVersion): Record<string, InputValue> {
  const out: Record<string, InputValue> = {};
  for (const [name, v] of Object.entries(version.variables)) out[name] = v.value;
  return out;
}

/** Wage categories the packs define (`wages_definition.bases` variables). */
export function wageCategories(ctx: RuleContext): readonly string[] {
  return ctx.variables('wages_definition', 'bases').map((v) => v.name);
}

export function computeEarnings(
  ctx: RuleContext,
  input: PeriodInput,
  segments: readonly SalarySegment[],
  days: Days,
): Earnings {
  const allowed = new Set(wageCategories(ctx));
  const checkCategory = (category: string, code: string) => {
    if (!allowed.has(category))
      throw new PayrollAbort(issue('UNKNOWN_WAGE_CATEGORY', 'blocking', { category, code }));
  };
  const lines = new Map<string, DraftLine>();
  const fullTime = segments.length === 1 && eq(days.payable, days.basis);
  const last = segments[segments.length - 1] as SalarySegment;
  let fullMonthRecurringTaxable = 0n;
  let fullMonthGross = 0n;
  const fullMonthTaxableCategories: Record<string, bigint> = {};

  for (const segment of segments) {
    const { version } = segment;
    let outcome;
    try {
      const compiled = ctx.compileStructure(
        version.components.map((c) => ({
          name: c.name,
          formula: c.formula,
          ...(c.eligibility !== undefined ? { eligibility: c.eligibility } : {}),
          ...(c.result !== undefined ? { result: c.result } : {}),
        })),
        declared(version),
      );
      outcome = ctx.evaluateStructure(compiled, segment.from, values(version));
    } catch (error) {
      if (error instanceof FormulaError) {
        const d = error.diagnostics[0];
        throw new PayrollAbort(
          issue('STRUCTURE_INVALID', 'blocking', {
            component: d?.component,
            error: d?.code,
            message: d?.message,
          }),
        );
      }
      if (error instanceof RulesError) {
        throw new PayrollAbort(
          issue('STRUCTURE_EVALUATION_FAILED', 'blocking', {
            error: error.code,
            message: error.message,
          }),
        );
      }
      throw error;
    }
    const payable = segmentPayable(days, segment);
    const params = { from: segment.from, to: segment.to, salaryFrom: version.effectiveFrom };
    for (const component of version.components) {
      if (!component.pay) continue;
      const code = `earning.${component.name}`;
      checkCategory(component.pay.category, code);
      const value = outcome.values.get(component.name);
      if (!value || value.t !== 'money') {
        throw new PayrollAbort(
          issue('STRUCTURE_INVALID', 'blocking', { component: component.name, error: 'NOT_MONEY' }),
        );
      }
      const full = value.v;
      if (segment === last) {
        fullMonthGross += full;
        if (component.pay.taxable) {
          fullMonthRecurringTaxable += full;
          const cat = component.pay.category;
          fullMonthTaxableCategories[cat] = (fullMonthTaxableCategories[cat] ?? 0n) + full;
        }
      }
      const explain: ExplainBlock[] = componentBlocks(
        explainWithDependencies(outcome, component.name),
        params,
      );
      const versionIds = [...outcome.versionIds];
      let amount: bigint;
      if (!component.pay.prorate) {
        // Not prorated: paid in full under the salary version in force at the end of the window.
        if (segment !== last) continue;
        amount = full;
      } else if (fullTime) {
        amount = full;
      } else {
        const p = prorate(ctx, input.policy, segment.from, full, payable, days.basis);
        amount = p.amount;
        explain.push({
          title: 'prorate',
          params: { payableDays: daysText(payable), basisDays: daysText(days.basis) },
          steps: p.outcome.steps,
        });
        versionIds.push(...p.outcome.versionIds);
      }
      const existing = lines.get(code);
      if (existing) {
        existing.amount += amount;
        existing.explain.push(...explain);
        existing.versionIds.push(...versionIds);
      } else {
        lines.set(code, {
          code,
          section: 'earnings',
          effect: 'earning',
          labelKey: component.labelKey ?? `payroll.component.${component.name}`,
          amount,
          wageBases: [],
          taxable: component.pay.taxable,
          explain,
          versionIds,
          category: component.pay.category,
        });
      }
    }
  }

  let recurringTaxable = 0n;
  const taxableCategories: Record<string, bigint> = {};
  for (const line of lines.values()) {
    if (!line.taxable) continue;
    recurringTaxable += line.amount;
    const cat = line.category as string;
    taxableCategories[cat] = (taxableCategories[cat] ?? 0n) + line.amount;
  }

  let oneOffTaxable = 0n;
  for (const one of input.oneOffEarnings) {
    const code = `oneoff.${one.code}`;
    checkCategory(one.category, code);
    if (lines.has(code)) {
      throw new PayrollAbort(issue('INVALID_INPUT', 'blocking', { field: 'oneOffEarnings', code }));
    }
    lines.set(code, {
      code,
      section: 'earnings',
      effect: 'earning',
      labelKey: one.labelKey ?? `payroll.oneoff.${one.code}`,
      amount: one.amount,
      wageBases: [],
      taxable: one.taxable,
      explain: [],
      versionIds: [],
      category: one.category,
    });
    if (one.taxable) oneOffTaxable += one.amount;
  }

  const categories: Record<string, bigint> = {};
  for (const name of allowed) categories[name] = 0n;
  for (const line of lines.values()) {
    if (line.category) categories[line.category] = (categories[line.category] ?? 0n) + line.amount;
  }
  return {
    lines: [...lines.values()],
    categories,
    recurringTaxable,
    oneOffTaxable,
    fullMonthRecurringTaxable,
    fullMonthGross,
    taxableCategories,
    fullMonthTaxableCategories,
  };
}
