import { addDays, parseDate, toEpochDay } from '@solarhr/rules';

/** ISO weekday of a date (1 = Monday … 7 = Sunday), from the epoch day (1970-01-01 was a Thursday). */
export function weekday(date: string): number {
  const d = toEpochDay(date);
  return ((((d + 3) % 7) + 7) % 7) + 1;
}

/**
 * The `n`th working day after `from` (not counting `from`): a working day is neither a weekly off
 * nor a holiday. `n` = 0 gives `from` itself.
 */
export function workingDaysAfter(
  from: string,
  n: number,
  weeklyOff: readonly number[],
  holidays: ReadonlySet<string>,
): string {
  let day = from;
  let left = n;
  let guard = 0;
  while (left > 0 && guard < 400) {
    day = addDays(day, 1);
    guard += 1;
    if (weeklyOff.includes(weekday(day)) || holidays.has(day)) continue;
    left -= 1;
  }
  return day;
}

/** First day of the month of a date (`YYYY-MM-01`) and its `YYYY-MM`. */
export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** The accounting year (first and last day) a date falls in, for a year starting in `startMonth`. */
export function accountingYearOf(date: string, startMonth: number): { from: string; to: string } {
  const { year, month } = parseDate(date);
  const y = month >= startMonth ? year : year - 1;
  const from = `${y}-${String(startMonth).padStart(2, '0')}-01`;
  const nextStart = `${startMonth === 1 ? y + 1 : y + 1}-${String(startMonth).padStart(2, '0')}-01`;
  return { from, to: addDays(nextStart, -1) };
}

/** `YYYY-MM-01` months from `from` to `to` (both inclusive). */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let { year, month } = parseDate(from);
  const end = parseDate(to);
  while (year < end.year || (year === end.year && month <= end.month)) {
    out.push(`${year}-${String(month).padStart(2, '0')}-01`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return out;
}

/** Last day of the month of a date. */
export function monthEnd(date: string): string {
  const { year, month } = parseDate(date);
  const next =
    month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  return addDays(next, -1);
}
