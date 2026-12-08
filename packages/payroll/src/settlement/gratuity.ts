/**
 * Gratuity (STAT-06): eligibility by completed service, the amount from the last drawn wage (the
 * `wages_definition` gratuity base), the part-year rounding, the ceiling, the death-or-disablement
 * waiver of the service threshold and the fixed-term pro-rata switch, all read from the `gratuity`
 * pack at the last working day. The liability (provision) is the same amount as if service ended on
 * a date, eligibility waived; the monthly accrual is the change in that liability.
 */
import type { BusinessDate, FormulaType, RuleBook, Scope } from '@solarhr/rules';
import { RuleContext, uniq } from '../context';
import type { ExplainBlock } from '../output';
import {
  boolValue,
  factsBlock,
  moneyValue,
  numberText,
  serviceLength,
  type ServiceLength,
} from './common';

export const GRATUITY_PACK = 'gratuity';

const PROVISION_VARS: Readonly<Record<string, FormulaType>> = {
  wage: 'money',
  service_years: 'number',
  statutory_liability: 'money',
};

export interface GratuityInput {
  readonly scope: Scope;
  readonly joiningDate: BusinessDate;
  /** Last day of service (the evaluation date). */
  readonly lastWorkingDay: BusinessDate;
  /** Monthly gratuity wage last drawn (`wages_definition.bases.gratuity_wage` of a full month). */
  readonly lastWage: bigint;
  readonly isFixedTerm: boolean;
  readonly deathOrDisablement: boolean;
}

export interface GratuityOutcome {
  readonly service: ServiceLength;
  readonly eligible: boolean;
  /** Service for eligibility, years as a decimal ("4.9167"). */
  readonly serviceYears: string;
  /** Years the amount is computed on ("5", or "1.5" pro rata). */
  readonly countableYears: string;
  readonly amount: bigint;
  /** The ceiling of the pack, for the screen ("ceiling reached"). */
  readonly ceiling: bigint;
  readonly ceilingReached: boolean;
  readonly explain: readonly ExplainBlock[];
  readonly versionIds: readonly string[];
}

/** Throws a RulesError when the pack does not resolve (the caller turns it into an issue). */
export function computeGratuity(book: RuleBook, input: GratuityInput): GratuityOutcome {
  const ctx = new RuleContext(book, book, input.scope);
  const service = serviceLength(input.joiningDate, input.lastWorkingDay);
  const date = input.lastWorkingDay;
  const out = ctx.components(GRATUITY_PACK, 'amount', date, {
    last_wage: input.lastWage,
    completed_years: service.completedYears,
    extra_months: service.extraMonths,
    is_fixed_term: input.isFixedTerm,
    death_or_disablement: input.deathOrDisablement,
  });
  const ceiling = ctx.resolve(GRATUITY_PACK, date).money('ceiling');
  const eligible = boolValue(out.values.get('eligible'));
  const amount = eligible ? moneyValue(out.values.get('gratuity')) : 0n;
  const serviceBlock = factsBlock('settlement.explain.service', [
    ['joined', input.joiningDate],
    ['last_working_day', input.lastWorkingDay],
    ['completed_years', String(service.completedYears)],
    ['extra_months', String(service.extraMonths)],
    ['extra_days_not_counted', String(service.extraDays)],
    ['last_wage', input.lastWage],
    ['fixed_term', input.isFixedTerm],
    ['death_or_disablement', input.deathOrDisablement],
  ]);
  const blocks: ExplainBlock[] = [serviceBlock];
  for (const e of out.explain) {
    blocks.push({
      title: `components:${GRATUITY_PACK}.amount`,
      params: { component: e.name },
      steps: [...e.eligibilitySteps, ...e.steps],
    });
  }
  return {
    service,
    eligible,
    serviceYears: numberText(out.values.get('service_years')),
    countableYears: numberText(out.values.get('countable_years')),
    amount,
    ceiling,
    ceilingReached: eligible && amount === ceiling,
    explain: blocks,
    versionIds: uniq(out.versionIds),
  };
}

/** The liability on a date: the gratuity if service ended that day, the service threshold waived. */
export function gratuityLiability(
  book: RuleBook,
  input: Omit<GratuityInput, 'deathOrDisablement'>,
): GratuityOutcome {
  return computeGratuity(book, { ...input, deathOrDisablement: true });
}

export interface GratuityAccrualInput {
  readonly scope: Scope;
  readonly joiningDate: BusinessDate;
  readonly isFixedTerm: boolean;
  /** Last day of the month accrued, and of the month before. */
  readonly monthEnd: BusinessDate;
  readonly previousMonthEnd: BusinessDate;
  /** Gratuity wage on each of the two dates. */
  readonly wage: bigint;
  readonly previousWage: bigint;
  /** When false, no liability is provided for until the person is eligible (company policy). */
  readonly accrueBeforeEligibility: boolean;
  /**
   * Company policy formula for the provision: money ← wage (money), service_years (number:
   * completed months / 12), statutory_liability (money: the statutory figure, part years rounded).
   * Omitted: the statutory figure itself (it moves only when a part year crosses the threshold).
   */
  readonly provisionFormula?: string | undefined;
}

export interface GratuityAccrual {
  readonly opening: bigint;
  readonly closing: bigint;
  /** closing − opening (negative when the wage fell). */
  readonly accrual: bigint;
  readonly eligible: boolean;
  readonly closingOutcome: GratuityOutcome;
  readonly versionIds: readonly string[];
}

/** Monthly provision for gratuity: the change in the liability over the month. */
export function gratuityAccrual(book: RuleBook, input: GratuityAccrualInput): GratuityAccrual {
  const at = (date: BusinessDate, wage: bigint) => {
    const liability = gratuityLiability(book, {
      scope: input.scope,
      joiningDate: input.joiningDate,
      lastWorkingDay: date,
      lastWage: wage,
      isFixedTerm: input.isFixedTerm,
    });
    const actual = computeGratuity(book, {
      scope: input.scope,
      joiningDate: input.joiningDate,
      lastWorkingDay: date,
      lastWage: wage,
      isFixedTerm: input.isFixedTerm,
      deathOrDisablement: false,
    });
    let provision = liability.amount;
    if (input.provisionFormula) {
      const ctx = new RuleContext(book, book, input.scope);
      const out = ctx.policyFormula(input.provisionFormula, PROVISION_VARS, 'money', date, {
        wage,
        service_years: { n: BigInt(liability.service.months), d: 12n },
        statutory_liability: liability.amount,
      });
      provision = moneyValue(out.value);
    }
    const amount = input.accrueBeforeEligibility || actual.eligible ? provision : 0n;
    return { amount, liability, eligible: actual.eligible };
  };
  const closing = at(input.monthEnd, input.wage);
  const opening =
    input.joiningDate > input.previousMonthEnd
      ? null
      : at(input.previousMonthEnd, input.previousWage);
  const openingAmount = opening?.amount ?? 0n;
  return {
    opening: openingAmount,
    closing: closing.amount,
    accrual: closing.amount - openingAmount,
    eligible: closing.eligible,
    closingOutcome: closing.liability,
    versionIds: uniq([
      ...closing.liability.versionIds,
      ...(opening ? opening.liability.versionIds : []),
    ]),
  };
}
