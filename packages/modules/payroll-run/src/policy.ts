import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import type { MidPeriodStrategy, PayrollPolicy } from '@solarhr/payroll';
import type { Resolution, RuleBook } from '@solarhr/rules';
import { COUNTRY, POLICY_PACK } from './constants';
import type { Thresholds } from './pure/variance';

/*
 * Reading the payroll policy pack on a date. The policy of a run is the version in force on the
 * run's pay date; its id travels with the run's pins, so a replay uses the same one.
 */

export class PolicyMissingError extends Error {
  constructor(readonly packKey: string) {
    super(`No payroll policy is in force.`);
    this.name = 'PolicyMissingError';
  }
}

/** The rule book as the system (policy is not personal data), after the caller's own permission checks. */
export function policyBook(s: ScopedSession): Promise<RuleBook> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  return loadRuleBook(system);
}

export interface PolicySettings {
  policy: PayrollPolicy;
  ageBands: { senior: number; superSenior: number };
  resident: boolean;
  thresholds: Thresholds;
  overtimeCategory: string;
  holidayWorkCategory: string;
  offCyclePtExempt: boolean;
  versionIds: string[];
}

const strategy = (value: string): MidPeriodStrategy =>
  value === 'apportion_wages' ? 'apportion_wages' : 'apportion_contributions';

const whole = (r: { n: bigint; d: bigint }): number => Number(r.n / r.d);

export function readPolicy(book: RuleBook, date: string): PolicySettings {
  let r: Resolution;
  try {
    r = book.resolve(POLICY_PACK, { date, scope: { country: COUNTRY } });
  } catch {
    throw new PolicyMissingError(POLICY_PACK);
  }
  const method = r.text('proration_method');
  const proration: PayrollPolicy['proration'] =
    method === 'fixed_days'
      ? { method: 'fixed_days', days: whole(r.count('proration_fixed_days')) }
      : method === 'working_days'
        ? { method: 'working_days' }
        : { method: 'calendar_days' };
  const voluntary = r.formula('voluntary_pf').source;
  const proofsFrom = whole(r.count('tax_proofs_from_month'));
  const percent = r.rate('variance_percent');
  const policy: PayrollPolicy = {
    proration,
    formulas: {
      prorate: r.formula('prorate').source,
      apportion: r.formula('apportion').source,
      averageDailyWage: r.formula('average_daily_wage').source,
      tdsInstalment: r.formula('tds_instalment').source,
      ...(voluntary ? { voluntaryPf: voluntary } : {}),
    },
    midPeriod: {
      default: strategy(r.text('mid_period_default')),
      byPack: { pf: strategy(r.text('mid_period_pf')) },
    },
    recoveryPriority: r
      .text('recovery_priority')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
    tax: {
      oneOffMethod: r.text('tax_one_off_method') === 'spread' ? 'spread' : 'tax_in_month',
      ...(proofsFrom >= 1 && proofsFrom <= 12 ? { proofsRequiredFromMonth: proofsFrom } : {}),
    },
  };
  return {
    policy,
    ageBands: {
      senior: whole(r.count('age_senior')),
      superSenior: whole(r.count('age_super_senior')),
    },
    resident: r.boolean('tax_resident'),
    thresholds: {
      percentBp: (percent.n * 10_000n) / percent.d,
      amount: r.money('variance_amount'),
    },
    overtimeCategory: r.text('overtime_category'),
    holidayWorkCategory: r.text('holiday_work_category'),
    offCyclePtExempt: r.boolean('off_cycle_pt_exempt'),
    versionIds: [...r.versionIds],
  };
}

/** The tax age band of a person on a date (the ages come from the policy pack). */
export function ageBandOf(
  dateOfBirth: string | null,
  on: string,
  bands: PolicySettings['ageBands'],
): 'below_60' | '60_to_79' | '80_plus' {
  if (!dateOfBirth) return 'below_60';
  const years = ageYears(dateOfBirth, on);
  if (years >= bands.superSenior) return '80_plus';
  if (years >= bands.senior) return '60_to_79';
  return 'below_60';
}

export function ageYears(dateOfBirth: string, on: string): number {
  const [by, bm, bd] = dateOfBirth.split('-').map(Number) as [number, number, number];
  const [oy, om, od] = on.split('-').map(Number) as [number, number, number];
  let years = oy - by;
  if (om < bm || (om === bm && od < bd)) years -= 1;
  return Math.max(0, years);
}
