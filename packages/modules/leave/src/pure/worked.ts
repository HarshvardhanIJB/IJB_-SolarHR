import { addDays, eachDate } from './dates';
import type { OffDay } from './stretch';
import type { TypeRules } from './type-rules';

/* Accrual by days worked, and the pause of accrual during long leave without pay. */

/**
 * The days on which accrual is stopped. `lwp` holds the thousandths of leave without pay on each
 * date. In one stretch: the days after the N-th day of an unbroken run (days off do not break it),
 * until the run ends. In a leave year: every day after the N-th day of the year, to the year's end.
 */
export function pausedDates(input: {
  rule: NonNullable<TypeRules['pause']>;
  lwp: ReadonlyMap<string, number>;
  isOff: OffDay;
  yearFrom: string;
  yearTo: string;
  /** Do not look further than this date. */
  upTo: string;
}): Set<string> {
  const limit = input.rule.lwpDays * 1000;
  const out = new Set<string>();
  const end = input.upTo < input.yearTo ? input.upTo : input.yearTo;
  if (input.rule.counting === 'leave_year') {
    let total = 0;
    for (const date of eachDate(input.yearFrom, end)) {
      if (total > limit || (total === limit && (input.lwp.get(date) ?? 0) > 0)) out.add(date);
      total += input.lwp.get(date) ?? 0;
    }
    return out;
  }
  // A run may have started before the year did.
  let start = input.yearFrom;
  while (input.lwp.has(addDays(start, -1)) || input.isOff(addDays(start, -1))) {
    start = addDays(start, -1);
    if (start < addDays(input.yearFrom, -400)) break;
  }
  let run = 0;
  let waiting: string[] = [];
  for (const date of eachDate(start, end)) {
    const milli = input.lwp.get(date) ?? 0;
    if (milli > 0) {
      run += milli;
      if (run > limit) {
        // Days off inside the run count as part of it.
        for (const d of waiting) out.add(d);
        out.add(date);
      }
      waiting = [];
    } else if (input.isOff(date)) {
      // Kept aside: they count only if the run goes on past the limit.
      if (run >= limit) waiting.push(date);
    } else {
      run = 0;
      waiting = [];
    }
  }
  for (const date of out) if (date < input.yearFrom) out.delete(date);
  return out;
}

/**
 * One day for every `perDays` days worked. Counted over the leave year to the end of the period, so
 * a remainder carries into the next credit: the result is what the year has earned less what it has
 * already been credited. `round` applies the policy's rounding to thousandths of a day.
 */
export function workedCredit(input: {
  workedMilliInYear: number;
  perDays: number;
  creditedMilliInYear: number;
  round: (numerator: bigint, denominator: bigint) => number;
  /** Room left under the balance cap; null = no cap. */
  roomMilli: number | null;
}): { earnedMilli: number; creditMilli: number } {
  const earned = input.round(BigInt(input.workedMilliInYear), BigInt(input.perDays));
  const due = Math.max(0, earned - input.creditedMilliInYear);
  return {
    earnedMilli: earned,
    creditMilli: input.roomMilli === null ? due : Math.min(due, Math.max(0, input.roomMilli)),
  };
}

/** What a day's attendance status counts towards days worked, in thousandths. */
const WORKED: Readonly<Record<string, number>> = {
  present: 1000,
  work_from_home: 1000,
  on_duty: 1000,
  half_day: 500,
};

/** Days worked among the records, less those on which accrual is stopped. */
export function workedMilli(
  records: readonly { workDate: string; status: string }[],
  paused?: ReadonlySet<string>,
): number {
  return records
    .filter((r) => !paused?.has(r.workDate))
    .reduce((sum, r) => sum + (WORKED[r.status] ?? 0), 0);
}
