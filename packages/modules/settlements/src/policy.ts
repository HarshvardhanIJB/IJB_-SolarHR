import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import type { SettlementPolicy } from '@solarhr/payroll';
import type { Resolution, RuleBook } from '@solarhr/rules';
import { ABSENCE_POLICY_PACK, COUNTRY, POLICY_PACK } from './constants';

/*
 * Reading the settlement policy pack on a date (the last working day of a settlement, the year end
 * of a bonus run). The version id travels with the result's pins.
 */

export class PolicyMissingError extends Error {
  constructor() {
    super('No settlement policy is in force.');
    this.name = 'PolicyMissingError';
  }
}

/** The rule book as the system (policy is not personal data), after the caller's own checks. */
export function rulesBook(s: ScopedSession): Promise<RuleBook> {
  return loadRuleBook(new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher()));
}

export interface SettlementPolicySettings {
  policy: SettlementPolicy;
  encashable: Set<string>;
  /** Most days encashed per type; null = no cap. */
  capDays: string | null;
  settlementBonus: boolean;
  bonusYearStartMonth: number;
  /** ISO weekday numbers (1 = Monday … 7 = Sunday). */
  weeklyOff: number[];
  resignationDays: number;
  accrueBeforeEligibility: boolean;
  provisionFormula: string;
  versionIds: string[];
}

const DAYS: Record<string, number> = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };
const whole = (r: { n: bigint; d: bigint }): number => Number(r.n / r.d);
const percentOf = (r: Resolution, name: string): string => {
  const f = r.field(name);
  return f.kind === 'rate' ? f.percent : '0';
};

/**
 * Whether an unserved notice is recovered from a person whose services end for abandonment: the
 * company's absence policy. `as_resignation`, or no version in force, leaves it to the settlement
 * policy's answer for a resignation.
 */
function abandonmentRecovery(book: RuleBook, date: string) {
  try {
    const r = book.resolve(ABSENCE_POLICY_PACK, { date, scope: { country: COUNTRY } });
    const choice = r.text('recover_notice_on_abandonment');
    return {
      recover: choice === 'recover' ? true : choice === 'waive' ? false : undefined,
      versionIds: r.versionIds,
    };
  } catch {
    return { recover: undefined, versionIds: [] as readonly string[] };
  }
}

export function readSettlementPolicy(book: RuleBook, date: string): SettlementPolicySettings {
  let r: Resolution;
  try {
    r = book.resolve(POLICY_PACK, { date, scope: { country: COUNTRY } });
  } catch {
    throw new PolicyMissingError();
  }
  const cap = whole(r.count('encashment_cap_days'));
  // The accounting year's first month is policy data: a value outside 1–12 is a broken policy, not a
  // reason to assume April (review).
  const startMonth = whole(r.count('bonus_year_start_month'));
  if (!(startMonth >= 1 && startMonth <= 12)) throw new PolicyMissingError();
  const abandonment = abandonmentRecovery(book, date);
  const exGratia = r.boolean('pay_ex_gratia')
    ? { formula: r.formula('ex_gratia').source, monthlyCap: r.money('ex_gratia_monthly_cap') }
    : null;
  return {
    policy: {
      encashmentFormula: r.formula('encashment').source,
      noticeFormula: r.formula('notice_pay').source,
      recoverNoticeShortfall: r.boolean('recover_notice_shortfall'),
      payNoticeShortfall: r.boolean('pay_notice_shortfall'),
      ...(abandonment.recover === undefined
        ? {}
        : { recoverNoticeOnAbandonment: abandonment.recover }),
      noticeRecoveryType: r.text('notice_recovery_type') || 'notice',
      bonusRatePercent: percentOf(r, 'bonus_rate'),
      exGratia,
      categories: {
        encashment: r.text('encashment_category'),
        noticePay: r.text('notice_pay_category'),
        gratuity: r.text('gratuity_category'),
        bonus: 'statutory_bonus',
        exGratia: r.text('ex_gratia_category'),
      },
    },
    encashable: new Set(
      r
        .text('encashable_leave_types')
        .split(',')
        .map((x) => x.trim().toUpperCase())
        .filter(Boolean),
    ),
    capDays: cap > 0 ? String(cap) : null,
    settlementBonus: r.boolean('settlement_bonus'),
    bonusYearStartMonth: startMonth,
    weeklyOff: r
      .text('weekly_off_days')
      .split(',')
      .map((x) => DAYS[x.trim().toLowerCase().slice(0, 3)])
      .filter((x): x is number => x !== undefined),
    resignationDays: whole(r.count('resignation_settlement_days')),
    accrueBeforeEligibility: r.boolean('gratuity_accrue_before_eligibility'),
    provisionFormula: r.formula('gratuity_provision').source,
    versionIds: [...r.versionIds, ...abandonment.versionIds],
  };
}
