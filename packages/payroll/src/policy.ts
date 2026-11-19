/**
 * Company policy formulas: every rounding the engine needs that no pack defines (proration,
 * apportioning, average daily wage, TDS instalments, voluntary PF) is a formula in the policy,
 * evaluated by the rules engine with explain output.
 */
import {
  FormulaError,
  type BusinessDate,
  type FormulaType,
  type InputValue,
  type Rational,
} from '@solarhr/rules';
import type { FormulaOutcome, RuleContext } from './context';
import { moneyOf } from './context';
import type { MidPeriodStrategy, PayrollPolicy } from './input';
import { PayrollAbort, issue } from './issues';

type PolicyFormula = keyof PayrollPolicy['formulas'];

const DECLARED: Record<PolicyFormula, Record<string, FormulaType>> = {
  prorate: { full_amount: 'money', payable_days: 'number', basis_days: 'number' },
  apportion: { amount: 'money', part_days: 'number', total_days: 'number' },
  averageDailyWage: { wage: 'money', days: 'number' },
  tdsInstalment: { remaining_tax: 'money', remaining_periods: 'number' },
  voluntaryPf: { contribution_wage: 'money', vpf_rate: 'number' },
};

export interface MoneyOutcome {
  readonly amount: bigint;
  readonly outcome: FormulaOutcome;
}

export function policyMoney(
  ctx: RuleContext,
  policy: PayrollPolicy,
  name: PolicyFormula,
  date: BusinessDate,
  variables: Readonly<Record<string, InputValue>>,
): MoneyOutcome {
  const source = policy.formulas[name];
  if (source === undefined) {
    throw new PayrollAbort(
      issue('MISSING_INPUT', 'blocking', { field: `policy.formulas.${name}` }),
    );
  }
  let outcome: FormulaOutcome;
  try {
    outcome = ctx.policyFormula(source, DECLARED[name], 'money', date, variables);
  } catch (error) {
    if (error instanceof FormulaError) {
      const d = error.diagnostics[0];
      throw new PayrollAbort(
        issue('POLICY_FORMULA_INVALID', 'blocking', {
          formula: name,
          error: d?.code,
          message: d?.message,
        }),
      );
    }
    throw error;
  }
  return { amount: moneyOf(outcome.value), outcome };
}

export const prorate = (
  ctx: RuleContext,
  policy: PayrollPolicy,
  date: BusinessDate,
  full: bigint,
  payable: Rational,
  basis: Rational,
) =>
  policyMoney(ctx, policy, 'prorate', date, {
    full_amount: full,
    payable_days: payable,
    basis_days: basis,
  });

export const apportion = (
  ctx: RuleContext,
  policy: PayrollPolicy,
  date: BusinessDate,
  amount: bigint,
  partDays: number,
  totalDays: number,
) =>
  policyMoney(ctx, policy, 'apportion', date, {
    amount,
    part_days: partDays,
    total_days: totalDays,
  });

/**
 * Default mid-period strategies when the policy names none: PF apportions wages by days and
 * applies each part's rules (EPFO's instruction for 1–16 / 17–30 Sep 2026; the ceiling is applied
 * as is to each part). Everything else (ESI above all, whose coverage test needs the monthly
 * wage) evaluates the full month under each part's rules and apportions the results by days.
 */
export const DEFAULT_MID_PERIOD: {
  readonly default: MidPeriodStrategy;
  readonly byPack: Readonly<Record<string, MidPeriodStrategy>>;
} = { default: 'apportion_contributions', byPack: { pf: 'apportion_wages' } };

export function strategyFor(policy: PayrollPolicy, packKey: string): MidPeriodStrategy {
  return (
    policy.midPeriod?.byPack?.[packKey] ??
    policy.midPeriod?.default ??
    DEFAULT_MID_PERIOD.byPack[packKey] ??
    DEFAULT_MID_PERIOD.default
  );
}
