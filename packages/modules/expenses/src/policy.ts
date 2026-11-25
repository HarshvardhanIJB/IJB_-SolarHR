import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import { evaluateLookup, type Resolution, type RuleBook } from '@solarhr/rules';
import { COUNTRY, POLICY_PACK } from './constants';
import type { LinePolicy, OverLimitAction, ThresholdPolicy, WindowPolicy } from './pure';

/*
 * Reading the expense policy. Every number comes from the rule versions in force on the date asked
 * for (the rules studio is the only place they are edited). The functions here are pure over a
 * `RuleBook`; `policyBook` loads the organisation's book. Policy is not personal data, so the module
 * reads the book as the system, after its own permission checks.
 */

export function policyBook(s: ScopedSession): Promise<RuleBook> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  return loadRuleBook(system);
}

const action = (value: string): OverLimitAction => (value === 'block' ? 'block' : 'exception');

function resolve(book: RuleBook, date: string): Resolution | null {
  try {
    return book.resolve(POLICY_PACK, { date, scope: { country: COUNTRY } });
  } catch {
    return null;
  }
}

class Reader {
  constructor(
    private readonly resolution: Resolution,
    private readonly keys: string[],
  ) {}
  private raw(field: string) {
    return evaluateLookup(this.resolution.lookup(field), this.keys);
  }
  money(field: string): bigint {
    const v = this.raw(field);
    if (v.t !== 'money') throw new TypeError(`${field} is not an amount`);
    return v.v;
  }
  bool(field: string): boolean {
    const v = this.raw(field);
    if (v.t !== 'boolean') throw new TypeError(`${field} is not a yes/no value`);
    return v.v;
  }
  text(field: string): string {
    const v = this.raw(field);
    if (v.t !== 'text') throw new TypeError(`${field} is not text`);
    return v.v;
  }
}

/** The policy of a grade and category on a date, or null when no version is in force or it has no value. */
export function readLinePolicy(
  book: RuleBook,
  input: { gradeCode: string | null; categoryCode: string; date: string },
): LinePolicy | null {
  const resolution = resolve(book, input.date);
  if (!resolution) return null;
  try {
    const r = new Reader(resolution, [input.gradeCode ?? '', input.categoryCode]);
    return {
      allowed: r.bool('allowed'),
      perBill: r.money('limit_per_bill'),
      perDay: r.money('limit_per_day'),
      perMonth: r.money('limit_per_month'),
      overLimitAction: action(r.text('over_limit_action')),
      fileRequiredOver: r.money('file_required_over'),
      originalsRequired: r.bool('originals_required'),
      taxable: r.bool('taxable_when_reimbursed'),
      versionIds: [resolution.versionId],
    };
  } catch {
    return null;
  }
}

const whole = (r: { n: bigint; d: bigint }): number => Number(r.n / r.d);

export function readWindow(book: RuleBook, date: string): WindowPolicy {
  const resolution = resolve(book, date);
  if (!resolution) return { days: 0, action: 'exception' };
  return {
    days: whole(resolution.count('claim_window_days')),
    action: action(resolution.text('claim_window_action')),
  };
}

export function readThresholds(book: RuleBook, date: string): ThresholdPolicy {
  const resolution = resolve(book, date);
  if (!resolution) return { financeAbove: 0n, directorAbove: 0n };
  return {
    financeAbove: resolution.money('finance_approval_above'),
    directorAbove: resolution.money('director_approval_above'),
  };
}

/** Rule version ids in force on a date (kept on the claim so a later change does not rewrite it). */
export function policyVersionIds(book: RuleBook, date: string): string[] {
  const resolution = resolve(book, date);
  return resolution ? [resolution.versionId] : [];
}
