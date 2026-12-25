/*
 * Calendar arithmetic on YYYY-MM-DD strings. UTC is used only as a neutral calendar: every date
 * passed in is already the organisation's own date.
 */

const at = (date: string) => new Date(`${date}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const d = at(date);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}

export const monthStart = (date: string): string => `${date.slice(0, 7)}-01`;

export function monthEnd(date: string): string {
  const d = at(monthStart(date));
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return iso(d);
}

/** The same day `months` later, or the last day of that month when it is shorter. */
export function addMonths(date: string, months: number): string {
  const d = at(monthStart(date));
  d.setUTCMonth(d.getUTCMonth() + months);
  const first = iso(d);
  const last = monthEnd(first);
  const day = date.slice(8, 10);
  return `${first.slice(0, 8)}${day}` > last ? last : `${first.slice(0, 8)}${day}`;
}

export const daysBetween = (from: string, to: string): number =>
  Math.round((at(to).getTime() - at(from).getTime()) / 86_400_000);

/** True for a real calendar date written YYYY-MM-DD. */
export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = at(value);
  return !Number.isNaN(d.getTime()) && iso(d) === value;
}

export const isMonth = (value: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
