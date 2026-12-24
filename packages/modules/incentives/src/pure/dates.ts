/*
 * Calendar-date arithmetic on `YYYY-MM-DD` text. Whole days only, no clock and no time zone: a date
 * is read as the same day everywhere.
 */

const DAY_MS = 86_400_000;

export const isDate = (text: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number) as [number, number, number];
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
};

const toDays = (date: string): number => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
};

const fromDays = (days: number): string => new Date(days * DAY_MS).toISOString().slice(0, 10);

export const addDays = (date: string, days: number): string => fromDays(toDays(date) + days);

/** `to` minus `from`, in days (negative when `to` is earlier). */
export const daysBetween = (from: string, to: string): number => toDays(to) - toDays(from);

/** Days from `from` to `to`, both counted. */
export const daysInclusive = (from: string, to: string): number => daysBetween(from, to) + 1;

export const monthStart = (date: string): string => `${date.slice(0, 7)}-01`;

export const monthEnd = (date: string): string => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return addDays(next, -1);
};

export const daysInMonth = (date: string): number =>
  daysInclusive(monthStart(date), monthEnd(date));

/** First day of the financial year (1 April) or calendar year the date falls in. */
export function yearStart(date: string, basis: 'fy' | 'calendar'): string {
  const y = Number(date.slice(0, 4));
  if (basis === 'calendar') return `${y}-01-01`;
  return Number(date.slice(5, 7)) >= 4 ? `${y}-04-01` : `${y - 1}-04-01`;
}

export const maxDate = (a: string, b: string): string => (a >= b ? a : b);
export const minDate = (a: string, b: string): string => (a <= b ? a : b);
