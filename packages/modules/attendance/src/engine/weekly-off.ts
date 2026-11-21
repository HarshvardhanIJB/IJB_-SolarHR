import { occurrenceInMonth, weekdayOf } from './time';

export interface OffDay {
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
  /** Which occurrences of the weekday in the month are off (1 = first … 5); null = every week. */
  weeks: readonly number[] | null;
}

/** True when `date` is a weekly off under the pattern's off days. */
export function isWeeklyOff(date: string, offDays: readonly OffDay[]): boolean {
  const weekday = weekdayOf(date);
  const occurrence = occurrenceInMonth(date);
  return offDays.some(
    (off) => off.weekday === weekday && (off.weeks === null || off.weeks.includes(occurrence)),
  );
}
