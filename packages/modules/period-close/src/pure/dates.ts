/*
 * Calendar dates as `YYYY-MM-DD` strings. Nothing here reads the clock: "today" is always an input
 * (the organisation's date, computed on the server).
 */

export const MILLI_PER_DAY = 1000;
export const MILLI_PER_HALF = 500;

export const isDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (b - a). */
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Number of days from `from` to `to`, both included; 0 when `to` is before `from`. */
export function countDays(from: string, to: string): number {
  return to < from ? 0 : diffDays(from, to) + 1;
}

export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export const dayOfMonth = (date: string): number => Number(date.slice(8, 10));
export const monthOf = (date: string): number => Number(date.slice(5, 7));
export const yearOf = (date: string): number => Number(date.slice(0, 4));

export const maxDate = (a: string, b: string): string => (a > b ? a : b);
export const minDate = (a: string, b: string): string => (a < b ? a : b);

/** Thousandths of a day as an exact decimal string without trailing zeros ("1.5", "12", "0.25"). */
export function formatDays(milli: number): string {
  if (!Number.isInteger(milli) || milli < 0)
    throw new RangeError('days must be a non-negative integer of thousandths');
  const whole = Math.trunc(milli / 1000);
  const frac = milli % 1000;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

/** Inverse of `formatDays`; at most three decimals. */
export function parseDays(text: string): number {
  const m = /^(\d{1,6})(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) throw new RangeError('not a day count');
  return Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
}
