import { eachDate } from './dates';
import { MILLI_PER_DAY, MILLI_PER_HALF, portionMilli, type Portion } from './types';

/*
 * How many days of leave a request counts. One function decides it, so a later rule (sandwich
 * rules, counting weekly offs inside long leave) changes this file and nothing else: the rules
 * object says what to skip and `adjust` may rewrite the counted days after the default pass.
 */

export type SkipReason = 'weekly_off' | 'holiday';

export interface CountedDay {
  date: string;
  /** What the employee asked for on this day. */
  portion: Portion;
  /** Counted against the balance, in thousandths of a day: 0 for a skipped day. */
  milliDays: number;
  skipped: SkipReason | null;
  /** The holiday's name for a skipped holiday. */
  label: string | null;
  /** A day off that counts because leave encloses it (the sandwich rule). */
  sandwiched?: SkipReason;
  /** The neighbouring request that, with this one, encloses the day. */
  bridge?: string;
}

export interface DayCountRules {
  skipWeeklyOffs: boolean;
  skipHolidays: boolean;
  /** Seam for sandwich rules and the like: receives the default result, returns the counted days. */
  adjust?: (days: readonly CountedDay[]) => readonly CountedDay[];
}

export const DEFAULT_DAY_COUNT_RULES: DayCountRules = { skipWeeklyOffs: true, skipHolidays: true };

export interface DayCountInput {
  from: string;
  to: string;
  startPortion: Portion;
  endPortion: Portion;
  isWeeklyOff: (date: string) => boolean;
  /** The holiday's name when the date is a holiday for this person, otherwise null. */
  holidayOn: (date: string) => string | null;
  rules?: DayCountRules;
}

export interface DayCountResult {
  days: CountedDay[];
  totalMilli: number;
  /** Calendar days from the first to the last date. */
  spanDays: number;
}

/** A translation key suffix for what is wrong with the dates and portions, or null when they are fine. */
export function validatePortions(
  from: string,
  to: string,
  startPortion: Portion,
  endPortion: Portion,
): 'badRange' | 'badPortions' | null {
  if (to < from) return 'badRange';
  if (from === to) return startPortion === endPortion ? null : 'badPortions';
  if (startPortion === 'first_half') return 'badPortions';
  if (endPortion === 'second_half') return 'badPortions';
  return null;
}

/** The portion of a given calendar day of a request. */
export function portionOn(
  date: string,
  from: string,
  to: string,
  startPortion: Portion,
  endPortion: Portion,
): Portion {
  if (date === from) return startPortion;
  if (date === to) return endPortion;
  return 'full';
}

export function countLeaveDays(input: DayCountInput): DayCountResult {
  const problem = validatePortions(input.from, input.to, input.startPortion, input.endPortion);
  if (problem) throw new RangeError(problem);
  const rules = input.rules ?? DEFAULT_DAY_COUNT_RULES;
  const dates = eachDate(input.from, input.to);
  let days: readonly CountedDay[] = dates.map((date): CountedDay => {
    const portion = portionOn(date, input.from, input.to, input.startPortion, input.endPortion);
    if (rules.skipWeeklyOffs && input.isWeeklyOff(date)) {
      return { date, portion, milliDays: 0, skipped: 'weekly_off', label: null };
    }
    const holiday = input.holidayOn(date);
    if (rules.skipHolidays && holiday !== null) {
      return { date, portion, milliDays: 0, skipped: 'holiday', label: holiday };
    }
    return { date, portion, milliDays: portionMilli(portion), skipped: null, label: holiday };
  });
  if (rules.adjust) days = rules.adjust(days);
  return {
    days: [...days],
    totalMilli: days.reduce((sum, d) => sum + d.milliDays, 0),
    spanDays: dates.length,
  };
}

/** Whether two requests of the same person clash on any day (two different half days of one day do not). */
export function portionsClash(a: Portion, b: Portion): boolean {
  if (a === 'full' || b === 'full') return true;
  return a === b;
}

export { MILLI_PER_DAY, MILLI_PER_HALF };
