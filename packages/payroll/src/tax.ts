/**
 * TDS on salary. The engine calls a TaxCalculator with the period's taxable figures and a set of
 * services that evaluate the `income_tax` pack (resolved at the pay date, recorded in the pin)
 * and the policy instalment formula. WP-35 (declarations, proofs, perquisites, previous employer)
 * plugs in by supplying its own calculator, or by filling `TaxInput.otherIncome/deductions`.
 */
import type {
  ComponentExplain,
  InputValue,
  Resolution,
  Value,
  VariableDeclaration,
} from '@solarhr/rules';
import type { FormulaOutcome, RuleContext } from './context';
import { moneyOf } from './context';
import type { PayPeriod, PayrollPolicy, TaxInput } from './input';
import { issue } from './issues';
import { componentBlocks } from './lines';
import type { ExplainBlock, Issue } from './output';
import { policyMoney } from './policy';
import type { TaxPolicy } from './tax/inputs';
import type { TaxSheet } from './tax/sheet';
import { INCOME_TAX } from './wiring';

export interface TaxRequest {
  readonly employeeId: string;
  readonly period: PayPeriod;
  readonly tax: TaxInput;
  /** The employee leaves in this period: no later pay periods in the tax year. */
  readonly exiting: boolean;
  /** Pay periods in the tax year after this one (0 when exiting). */
  readonly periodsRemainingAfterThis: number;
  /** Taxable structure pay this period. */
  readonly recurringTaxable: bigint;
  /** Taxable one-offs and arrears this period (taxed in the period they are paid). */
  readonly oneOffTaxable: bigint;
  /** Taxable structure pay for a full month at the current salary (for projection). */
  readonly fullMonthRecurringTaxable: bigint;
  // ---- Added by WP-35 (optional so hand-built requests keep working).
  readonly employment?: { readonly joiningDate: string; readonly exitDate?: string | undefined };
  /** Taxable structure pay this period by wage category. */
  readonly taxableCategories?: Readonly<Record<string, bigint>>;
  /** Taxable structure pay for a full month at the current salary, by wage category. */
  readonly fullMonthTaxableCategories?: Readonly<Record<string, bigint>>;
  /** Professional tax deducted earlier in the year (employee input) and in this period. */
  readonly professionalTax?: { readonly ytd: bigint; readonly thisPeriod: bigint };
  /** Company tax policy (one-off method, proof cut-off). */
  readonly policy?: TaxPolicy;
  /** WP-39: a payment after exit (`exiting` is also true; no month after the last day counts). */
  readonly afterExit?: boolean;
}

export interface IncomeTaxOutcome {
  readonly values: ReadonlyMap<string, Value>;
  readonly explain: readonly ComponentExplain[];
  readonly versionIds: readonly string[];
}

export interface TaxServices {
  /** Evaluate `income_tax.computation` at the pay date. */
  incomeTax(variables: Readonly<Record<string, InputValue>>): IncomeTaxOutcome;
  /** A text field of the income_tax version in force at the pay date (law, sections, year). */
  incomeTaxText(field: string): string;
  /** The policy TDS instalment formula. */
  instalment(
    remainingTax: bigint,
    remainingPeriods: number,
  ): { readonly amount: bigint; readonly explain: ExplainBlock };
  // ---- Added by WP-35.
  /** The income_tax version in force at the pay date (recorded in the pin). */
  incomeTaxRules(): Resolution;
  /** Declared variables of an income_tax formula or components field. */
  incomeTaxVariables(field: string): readonly VariableDeclaration[];
  /** Evaluate any components field of income_tax at the pay date. */
  incomeTaxComponents(
    field: string,
    variables: Readonly<Record<string, InputValue>>,
  ): IncomeTaxOutcome;
  /** Evaluate a formula field of income_tax at the pay date. */
  incomeTaxFormula(field: string, variables: Readonly<Record<string, InputValue>>): FormulaOutcome;
}

export interface TaxResult {
  /** TDS for this period (never negative). */
  readonly amount: bigint;
  readonly explain: readonly ExplainBlock[];
  /** Displayed with the result (law, sections, projection figures), as text. */
  readonly facts: Readonly<Record<string, string>>;
  readonly issues: readonly Issue[];
  readonly versionIds: readonly string[];
  /** Tax sheet (WP-35 calculator); copied to `EmployeeResult.taxSheet`. */
  readonly sheet?: TaxSheet;
}

export interface TaxCalculator {
  readonly id: string;
  calculate(request: TaxRequest, services: TaxServices): TaxResult;
}

export function taxServices(
  ctx: RuleContext,
  policy: PayrollPolicy,
  period: PayPeriod,
): TaxServices {
  return {
    incomeTax(variables) {
      const out = ctx.components(INCOME_TAX.pack, INCOME_TAX.field, period.payDate, variables);
      return { values: out.values, explain: out.explain, versionIds: out.versionIds };
    },
    incomeTaxText(field) {
      return ctx.resolve(INCOME_TAX.pack, period.payDate).text(field);
    },
    incomeTaxRules() {
      return ctx.resolve(INCOME_TAX.pack, period.payDate);
    },
    incomeTaxVariables(field) {
      return ctx.variables(INCOME_TAX.pack, field);
    },
    incomeTaxComponents(field, variables) {
      const out = ctx.components(INCOME_TAX.pack, field, period.payDate, variables);
      return { values: out.values, explain: out.explain, versionIds: out.versionIds };
    },
    incomeTaxFormula(field, variables) {
      return ctx.formula(INCOME_TAX.pack, field, period.payDate, variables);
    },
    instalment(remainingTax, remainingPeriods) {
      const m = policyMoney(ctx, policy, 'tdsInstalment', period.payDate, {
        remaining_tax: remainingTax,
        remaining_periods: remainingPeriods,
      });
      return {
        amount: m.amount,
        explain: {
          title: 'tds_instalment',
          params: {
            remainingTax: String(remainingTax),
            remainingPeriods: String(remainingPeriods),
          },
          steps: m.outcome.steps,
        },
      };
    },
  };
}

/**
 * Baseline: project the year's taxable salary as year-to-date + this period + a full month at the
 * current salary for each remaining period; tax it with `income_tax.computation`; spread what is
 * still due over this and the remaining periods with the policy instalment formula. Tax on this
 * period's one-offs and arrears is the difference between the projections with and without
 * them, taken in full now.
 */
export const projectionTaxCalculator: TaxCalculator = {
  id: 'projection/1',
  calculate(request, services) {
    const t = request.tax;
    const base =
      t.ytdTaxableSalary +
      request.recurringTaxable +
      request.fullMonthRecurringTaxable * BigInt(request.periodsRemainingAfterThis);
    const annual = (salary: bigint) =>
      services.incomeTax({
        salary_income: salary,
        other_income: t.otherIncome ?? 0n,
        deductions: t.deductions ?? 0n,
        tax_regime: t.regime,
        age_band: t.ageBand,
        is_resident: t.resident,
      });
    const regular = annual(base);
    const regularTax = moneyOf(regular.values.get(INCOME_TAX.total));
    const explain: ExplainBlock[] = componentBlocks(regular.explain, { projection: 'regular' });
    const versionIds = [...regular.versionIds];

    const stillDue = regularTax > t.ytdTds ? regularTax - t.ytdTds : 0n;
    const inst = services.instalment(stillDue, request.periodsRemainingAfterThis + 1);
    explain.push(inst.explain);

    let oneOffTax = 0n;
    let withOneOffs = regularTax;
    if (request.oneOffTaxable !== 0n) {
      const total = annual(base + request.oneOffTaxable);
      withOneOffs = moneyOf(total.values.get(INCOME_TAX.total));
      oneOffTax = withOneOffs - regularTax;
      explain.push(...componentBlocks(total.explain, { projection: 'with_one_offs' }));
      versionIds.push(...total.versionIds);
    }
    const issues: Issue[] = [];
    let amount = inst.amount + oneOffTax;
    if (amount < 0n) {
      issues.push(issue('TDS_NEGATIVE_CLAMPED', 'warning', { computed: String(amount) }));
      amount = 0n;
    }
    return {
      amount,
      explain,
      facts: {
        calculator: 'projection/1',
        law: services.incomeTaxText('law'),
        taxYear: services.incomeTaxText('tax_year'),
        section: services.incomeTaxText('salary_tds_section'),
        regime: t.regime,
        projectedSalary: String(base),
        annualTax: String(regularTax),
        annualTaxWithOneOffs: String(withOneOffs),
        periodsRemainingAfterThis: String(request.periodsRemainingAfterThis),
      },
      issues,
      versionIds,
    };
  },
};
