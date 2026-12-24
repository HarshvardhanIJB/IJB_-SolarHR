/*
 * Calendar arithmetic on `YYYY-MM-DD` strings. Pure: no clock, no time zone (a date is a date).
 */

export interface DateRange {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;

const toUtc = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const fromUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && fromUtc(toUtc(value)) === value;
}

export const addDays = (date: string, days: number): string => fromUtc(toUtc(date) + days * DAY_MS);

/** Monday = 1 … Sunday = 7. */
export function weekdayOf(date: string): number {
  return new Date(toUtc(date)).getUTCDay() || 7;
}

export function datesIn(range: DateRange): string[] {
  const out: string[] = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * The week that holds `date`: the week already recorded that covers it, else seven days starting on
 * the configured weekday, cut short so it never overlaps a recorded week (which happens only once,
 * after the start day is changed).
 */
export function weekRange(
  date: string,
  weekStartDay: number,
  recorded: readonly DateRange[] = [],
): DateRange {
  const own = recorded.find((w) => w.from <= date && w.to >= date);
  if (own) return { from: own.from, to: own.to };
  const back = (weekdayOf(date) - weekStartDay + 7) % 7;
  let from = addDays(date, -back);
  let to = addDays(from, 6);
  for (const w of recorded) {
    if (w.to < date && w.to >= from) from = addDays(w.to, 1);
    if (w.from > date && w.from <= to) to = addDays(w.from, -1);
  }
  return { from, to };
}
