/**
 * Statutory bonus (STAT-05, PAY-14) for one person and one accounting year (or the part of it
 * worked). Month by month the pack's `monthly_bonus_wage` decides the bonus wage (nil above the
 * eligibility wage, capped at the calculation ceiling or the minimum wage if higher); the year's
 * sum, the rate the company chose (clamped by the pack between its minimum and maximum) and the
 * days worked go to `annual_bonus`. Part-year service is pro rata by construction (only months
 * worked are summed). Months above the eligibility wage earn no statutory bonus; a company may pay
 * ex-gratia on them: a separate policy line, never mixed with the statutory figure.
 */
import {
  percentToRational,
  type BusinessDate,
  type FormulaType,
  type RuleBook,
  type Scope,
} from '@solarhr/rules';
import { RuleContext, uniq } from '../context';
import type { ExplainBlock } from '../output';
import { dec } from '../time';
import { decimalText, factsBlock, moneyValue, numberText } from './common';

export const BONUS_PACK = 'bonus';

export interface BonusMonth {
  /** First day of the pay month. */
  readonly periodFrom: BusinessDate;
  /** `wages_definition.bases.bonus_wage` of the month (what was paid). */
  readonly bonusWage: bigint;
  /** Days worked in the month (paid days, leave with wages included). */
  readonly daysWorked: string;
  /** Monthly minimum wage that applies to the person, 0 when none applies. */
  readonly minimumWageMonthly: bigint;
}

export interface ExGratiaPolicy {
  /** money ← year_wages (money), months (number). Company policy, not statute. */
  readonly formula: string;
  /** Each month's wage counted for ex-gratia is capped at this (0 = no cap). */
  readonly monthlyCap: bigint;
}

export interface BonusInput {
  readonly scope: Scope;
  /** Date the annual figure is evaluated on (year end, or the last working day). */
  readonly date: BusinessDate;
  readonly months: readonly BonusMonth[];
  /** Rate chosen by the company, in percent ("8.33", "20"). The pack clamps it. */
  readonly ratePercent: string;
  readonly exGratia: ExGratiaPolicy | null;
}

export type BonusExclusion = 'no_wages' | 'below_days' | 'above_wage' | null;

export interface BonusMonthOutcome extends BonusMonth {
  /** The month's bonus wage after the eligibility test and the ceiling. */
  readonly countedWage: bigint;
  /** True when the month's wage was above the eligibility wage (ex-gratia month). */
  readonly aboveEligibility: boolean;
}

export interface BonusOutcome {
  readonly months: readonly BonusMonthOutcome[];
  readonly yearBonusWages: bigint;
  readonly daysWorked: string;
  /** The rate applied after the pack's clamp, percent. */
  readonly rateApplied: string;
  readonly eligible: boolean;
  readonly exclusion: BonusExclusion;
  readonly bonus: bigint;
  readonly exGratiaWages: bigint;
  readonly exGratia: bigint;
  readonly explain: readonly ExplainBlock[];
  readonly exGratiaExplain: readonly ExplainBlock[];
  readonly versionIds: readonly string[];
}

const EX_GRATIA_VARS: Readonly<Record<string, FormulaType>> = {
  year_wages: 'money',
  months: 'number',
};

export function computeBonus(book: RuleBook, input: BonusInput): BonusOutcome {
  const ctx = new RuleContext(book, book, input.scope);
  const versionIds: string[] = [];
  const explain: ExplainBlock[] = [];
  const months: BonusMonthOutcome[] = [];
  let yearWages = 0n;
  let days = dec('0');
  let exWages = 0n;
  let exMonths = 0;
  for (const m of [...input.months].sort((a, b) => (a.periodFrom < b.periodFrom ? -1 : 1))) {
    const resolution = ctx.resolve(BONUS_PACK, m.periodFrom);
    const ceiling = resolution.money('eligibility_wage_ceiling');
    const out = ctx.formula(BONUS_PACK, 'monthly_bonus_wage', m.periodFrom, {
      bonus_wage: m.bonusWage,
      minimum_wage_monthly: m.minimumWageMonthly,
    });
    versionIds.push(...out.versionIds);
    const counted = moneyValue(out.value);
    const above = m.bonusWage > ceiling;
    months.push({ ...m, countedWage: counted, aboveEligibility: above });
    yearWages += counted;
    const d = dec(m.daysWorked);
    days = { n: days.n * d.d + d.n * days.d, d: days.d * d.d };
    if (above) {
      const capped =
        input.exGratia && input.exGratia.monthlyCap > 0n && m.bonusWage > input.exGratia.monthlyCap
          ? input.exGratia.monthlyCap
          : m.bonusWage;
      exWages += capped;
      exMonths += 1;
    }
    explain.push({
      title: `formula:${BONUS_PACK}.monthly_bonus_wage`,
      params: { month: m.periodFrom.slice(0, 7) },
      steps: out.steps,
    });
  }
  const daysText = decimalText(days, 2);
  if (months.length === 0) {
    return {
      months,
      yearBonusWages: 0n,
      daysWorked: '0',
      rateApplied: '0',
      eligible: false,
      exclusion: 'no_wages',
      bonus: 0n,
      exGratiaWages: 0n,
      exGratia: 0n,
      explain,
      exGratiaExplain: [],
      versionIds: uniq(versionIds),
    };
  }
  const annual = ctx.components(BONUS_PACK, 'annual_bonus', input.date, {
    year_bonus_wages: yearWages,
    declared_rate: percentToRational(input.ratePercent),
    days_worked: days,
  });
  versionIds.push(...annual.versionIds);
  for (const e of annual.explain)
    explain.push({
      title: `components:${BONUS_PACK}.annual_bonus`,
      params: { component: e.name },
      steps: [...e.eligibilitySteps, ...e.steps],
    });
  const minDays = ctx.resolve(BONUS_PACK, input.date).count('minimum_days_worked');
  const bonus = moneyValue(annual.values.get('bonus'));
  const rate = annual.values.get('rate_applied');
  const rateApplied =
    rate && rate.t === 'number'
      ? decimalText({ n: rate.v.n * 100n, d: rate.v.d }, 4)
      : numberText(rate);
  const eligible = bonus > 0n;
  const shortOfDays = days.n * minDays.d < minDays.n * days.d;
  const exclusion: BonusExclusion = eligible
    ? null
    : yearWages === 0n
      ? exMonths > 0
        ? 'above_wage'
        : 'no_wages'
      : shortOfDays
        ? 'below_days'
        : 'no_wages';

  let exGratia = 0n;
  const exGratiaExplain: ExplainBlock[] = [];
  if (input.exGratia && exWages > 0n) {
    const out = ctx.policyFormula(input.exGratia.formula, EX_GRATIA_VARS, 'money', input.date, {
      year_wages: exWages,
      months: exMonths,
    });
    exGratia = moneyValue(out.value);
    versionIds.push(...out.versionIds);
    exGratiaExplain.push(
      factsBlock('settlement.explain.exGratiaWages', [
        ['months_above_eligibility_wage', String(exMonths)],
        ['monthly_cap', input.exGratia.monthlyCap],
        ['year_wages', exWages],
      ]),
      { title: 'policy:settlement_policy.ex_gratia', steps: out.steps },
    );
  }
  return {
    months,
    yearBonusWages: yearWages,
    daysWorked: daysText,
    rateApplied,
    eligible,
    exclusion,
    bonus,
    exGratiaWages: exWages,
    exGratia,
    explain,
    exGratiaExplain,
    versionIds: uniq(versionIds),
  };
}
