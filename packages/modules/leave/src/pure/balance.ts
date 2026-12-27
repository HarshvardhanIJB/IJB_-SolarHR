import { daysBetween } from './dates';
import { portionsClash } from './daycount';
import type { Portion } from './types';

/*
 * Balances from the ledger. A balance is the sum of the entries; credits that lapse (compensatory
 * days off) are matched against debits oldest-expiry first, so the unused part of each credit is
 * known when it expires and what is already past its expiry is not offered to a new request.
 */

export interface LedgerLine {
  id: string;
  kind: 'credit' | 'debit' | 'adjustment' | 'expiry' | 'opening';
  milliDays: number;
  effectiveOn: string;
  expiresOn: string | null;
  /** For an expiry: the credit it expired. */
  sourceId: string | null;
}

export const sumBalance = (lines: readonly LedgerLine[]): number =>
  lines.reduce((sum, line) => sum + line.milliDays, 0);

export interface CreditRemainder {
  id: string;
  /** '9999-12-31' for a credit that never lapses, listed only when asked for. */
  expiresOn: string;
  /** What is left of the credit: not used by a debit and not yet expired by an expiry entry. */
  remainingMilli: number;
}

/**
 * The unused part of every credit that lapses. Debits (and negative adjustments) are matched against
 * credits in order of expiry, credits that never lapse last; an expiry entry removes its own credit's rest.
 */
export function creditRemainders(
  lines: readonly LedgerLine[],
  options: { neverLapsing?: boolean } = {},
): CreditRemainder[] {
  const credits = lines
    .filter(
      (l) =>
        l.kind === 'credit' ||
        ((l.kind === 'adjustment' || l.kind === 'opening') && l.milliDays > 0),
    )
    .map((l) => ({ line: l, left: l.milliDays }))
    .sort((a, b) => {
      const ea = a.line.expiresOn ?? '9999-12-31';
      const eb = b.line.expiresOn ?? '9999-12-31';
      return ea === eb
        ? a.line.effectiveOn.localeCompare(b.line.effectiveOn)
        : ea.localeCompare(eb);
    });
  for (const expiry of lines.filter((l) => l.kind === 'expiry' && l.sourceId)) {
    const target = credits.find((c) => c.line.id === expiry.sourceId);
    if (target) target.left += expiry.milliDays;
  }
  let toUse = lines
    .filter((l) => l.milliDays < 0 && l.kind !== 'expiry')
    .reduce((sum, l) => sum - l.milliDays, 0);
  for (const credit of credits) {
    if (toUse <= 0) break;
    const used = Math.min(credit.left, toUse);
    credit.left -= used;
    toUse -= used;
  }
  return credits
    .filter((c) => options.neverLapsing === true || c.line.expiresOn !== null)
    .map((c) => ({
      id: c.line.id,
      expiresOn: c.line.expiresOn ?? '9999-12-31',
      remainingMilli: Math.max(0, c.left),
    }));
}

/** What may be used on a date: the balance without credits that are past their expiry and not yet expired by the job. */
export function availableMilli(lines: readonly LedgerLine[], asOf: string): number {
  const lapsed = creditRemainders(lines)
    .filter((c) => c.expiresOn < asOf)
    .reduce((sum, c) => sum + c.remainingMilli, 0);
  return sumBalance(lines) - lapsed;
}

export type BalanceCheck = { ok: true } | { ok: false; code: 'insufficient'; shortMilli: number };

/**
 * Whether a request fits the balance. `mode` is policy: `block` refuses a request larger than what is
 * available after the days already waiting for approval; `none` never checks (unpaid leave).
 */
export function checkBalance(input: {
  mode: 'block' | 'none';
  availableMilli: number;
  pendingMilli: number;
  requestedMilli: number;
}): BalanceCheck {
  if (input.mode === 'none') return { ok: true };
  const short = input.requestedMilli + input.pendingMilli - input.availableMilli;
  return short > 0 ? { ok: false, code: 'insufficient', shortMilli: short } : { ok: true };
}

export interface RangeClaim {
  fromDate: string;
  toDate: string;
  startPortion: Portion;
  endPortion: Portion;
}

/** Whether two requests of one person cover the same part of any day. */
export function requestsOverlap(a: RangeClaim, b: RangeClaim): boolean {
  if (a.toDate < b.fromDate || b.toDate < a.fromDate) return false;
  const first = a.fromDate > b.fromDate ? a.fromDate : b.fromDate;
  const last = a.toDate < b.toDate ? a.toDate : b.toDate;
  const portionOf = (r: RangeClaim, date: string): Portion =>
    date === r.fromDate ? r.startPortion : date === r.toDate ? r.endPortion : 'full';
  // Only the first and last overlapping dates can be partial.
  for (const date of first === last ? [first] : [first, last]) {
    if (portionsClash(portionOf(a, date), portionOf(b, date))) return true;
  }
  return daysBetween(first, last) >= 2; // a shared middle day is full on both sides
}
