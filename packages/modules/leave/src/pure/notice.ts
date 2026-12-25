import { addDays, daysBetween } from './dates';
import type { NoticeTier, NoticeUnit } from './type-rules';
import type { OffDay } from './stretch';

/*
 * Asking ahead. A tier applies to requests of more than so many days; when several apply, the one
 * that asks for the earliest application wins. Days and working days are counted back from the first
 * day of leave; hours from the start of the shift on that day.
 */

export interface NoticeInput {
  tiers: readonly NoticeTier[];
  /** Days the request counts, in thousandths. */
  milliDays: number;
  fromDate: string;
  today: string;
  now: Date;
  /** The instant the shift starts on a date (midnight when the person has none). */
  shiftStart: (date: string) => Date;
  isOff: OffDay;
}

export interface NoticeProblem {
  amount: number;
  unit: NoticeUnit;
  /** The earliest first day that could be asked for now. */
  earliest: string;
}

const HOUR = 3_600_000;

function met(tier: NoticeTier, from: string, input: NoticeInput): boolean {
  if (tier.amount === 0) return true;
  if (tier.unit === 'days') return daysBetween(input.today, from) >= tier.amount;
  if (tier.unit === 'working_days') {
    let count = 0;
    for (let d = addDays(input.today, 1); d <= from && count < tier.amount; d = addDays(d, 1)) {
      if (!input.isOff(d)) count += 1;
    }
    return count >= tier.amount;
  }
  return input.shiftStart(from).getTime() - input.now.getTime() >= tier.amount * HOUR;
}

/** The longest search for an earliest date: past it the rule cannot be met. */
const SEARCH_DAYS = 800;

export function checkNotice(input: NoticeInput): NoticeProblem | null {
  const applying = input.tiers.filter(
    (t) => t.moreThanDays === 0 || input.milliDays > t.moreThanDays * 1000,
  );
  const failed = applying.filter((t) => !met(t, input.fromDate, input));
  if (failed.length === 0) return null;
  let earliest = input.today;
  for (let i = 0; i < SEARCH_DAYS; i += 1) {
    if (applying.every((t) => met(t, earliest, input))) break;
    earliest = addDays(earliest, 1);
  }
  // Name the tier that pushes the date furthest.
  const strictest = [...failed].sort(
    (a, b) => b.moreThanDays - a.moreThanDays || b.amount - a.amount,
  )[0]!;
  return { amount: strictest.amount, unit: strictest.unit, earliest };
}

/**
 * Emergency leave needs no notice, but the manager must have been told within so many hours of the
 * shift starting. A request made inside that time tells them by itself; a later one says when.
 */
export function checkToldManager(input: {
  withinHours: number;
  now: Date;
  shiftStart: Date;
  toldAt: Date | null;
}): 'tellMissing' | 'toldLate' | null {
  const deadline = input.shiftStart.getTime() + input.withinHours * HOUR;
  if (input.now.getTime() <= deadline) return null;
  if (!input.toldAt || input.toldAt.getTime() > input.now.getTime()) return 'tellMissing';
  return input.toldAt.getTime() <= deadline ? null : 'toldLate';
}
