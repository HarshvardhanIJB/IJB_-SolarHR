/**
 * Calendar-date helpers on ISO date strings (YYYY-MM-DD). Dates without time avoid timezone drift.
 */
import { dateLocale } from './format';

export type ISODate = string;

export function toISO(d: Date): ISODate {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function fromISO(iso: ISODate): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

export function addDays(iso: ISODate, n: number): ISODate {
  const d = fromISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

export function addMonths(iso: ISODate, n: number): ISODate {
  const d = fromISO(iso);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return toISO(d);
}

export function startOfMonth(iso: ISODate): ISODate {
  return iso.slice(0, 8) + '01';
}

export function startOfWeek(iso: ISODate, weekStartsOn = 1): ISODate {
  const d = fromISO(iso);
  const diff = (d.getDay() - weekStartsOn + 7) % 7;
  return addDays(iso, -diff);
}

export function isSameMonth(a: ISODate, b: ISODate): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

export function daysInMonth(iso: ISODate): number {
  const d = fromISO(iso);
  return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
}

/** 6×7 grid of dates covering the month of `month`. */
export function monthGrid(month: ISODate, weekStartsOn = 1): ISODate[] {
  const first = startOfWeek(startOfMonth(month), weekStartsOn);
  return Array.from({ length: 42 }, (_, i) => addDays(first, i));
}

export function weekDays(start: ISODate): ISODate[] {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function compareISO(a: ISODate, b: ISODate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isBetween(d: ISODate, a: ISODate, b: ISODate): boolean {
  const [lo, hi] = compareISO(a, b) <= 0 ? [a, b] : [b, a];
  return d >= lo && d <= hi;
}

export function isWeekend(iso: ISODate): boolean {
  const day = fromISO(iso).getDay();
  return day === 0 || day === 6;
}

/**
 * The name of the weekday of a calendar date ("Mon", "Monday", "M"). Read in UTC both ways, so it
 * is the same weekday in every browser zone, east or west of UTC.
 */
export function weekdayName(
  iso: ISODate,
  locale: string,
  style: 'narrow' | 'short' | 'long' = 'short',
): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(dateLocale(locale), { weekday: style, timeZone: 'UTC' }).format(
    new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)),
  );
}

export function weekdayLabels(
  locale: string,
  weekStartsOn = 1,
  style: 'narrow' | 'short' = 'short',
): string[] {
  // 2024-01-01 is a Monday
  return Array.from({ length: 7 }, (_, i) =>
    weekdayName(`2024-01-${pad2(1 + ((i + weekStartsOn - 1 + 7) % 7))}`, locale, style),
  );
}

export function monthLabel(iso: ISODate, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(fromISO(iso));
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** The date, moved inside [min, max] when it is outside. */
export function clampDate(iso: ISODate, min?: ISODate, max?: ISODate): ISODate {
  if (min && iso < min) return min;
  if (max && iso > max) return max;
  return iso;
}

/**
 * The years a year list offers: those of `min` and `max`. A field without a bound goes a hundred
 * years back (dates of birth) and twenty ahead (passport expiry), and always includes `shown`.
 */
export function yearRange(
  shown: number,
  today: ISODate,
  min?: ISODate,
  max?: ISODate,
): { from: number; to: number } {
  const year = Number(today.slice(0, 4));
  return {
    from: min ? Number(min.slice(0, 4)) : Math.min(year - 100, shown),
    to: max ? Number(max.slice(0, 4)) : Math.max(year + 20, shown),
  };
}

const MONTH_WORDS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

/** What a two-digit year is read against: today, and the field's bounds. */
export interface TwoDigitYears {
  today: ISODate;
  min?: ISODate | undefined;
  max?: ISODate | undefined;
}

const realDate = (year: number, month: number, day: number): ISODate | null => {
  if (month < 1 || month > 12 || year < 1000) return null;
  if (day < 1 || day > daysInMonth(`${year}-${pad2(month)}-01`)) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
};

/**
 * A date typed day first: "05/10/2026", "5-10-2026", "5 Oct 2026" or "05102026"; a pasted
 * "2026-10-05" is read too. Null until it is complete and real (no 31 April).
 *
 * A two-digit year ("5/10/26") is read only with `years`, and only when one century fits: between
 * eighty years back and twenty ahead of today, and inside min and max. Without `years` (while the
 * year is still being typed) it takes four digits.
 */
export function parseDayFirst(text: string, years?: TwoDigitYears): ISODate | null {
  const typed = text.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typed);
  if (iso) return realDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const match =
    /^(\d{2})(\d{2})(\d{4})$/.exec(typed) ??
    /^(\d{1,2})[\s./-]+(\d{1,2}|[A-Za-z]{3,9})[\s./-]+(\d{4}|\d{2})$/.exec(typed);
  if (!match) return null;
  const day = Number(match[1]);
  const word = match[2]!;
  const month = /^\d+$/.test(word)
    ? Number(word)
    : MONTH_WORDS.indexOf(word.slice(0, 3).toLowerCase()) + 1;
  if (match[3]!.length === 4) return realDate(Number(match[3]), month, day);
  if (!years) return null;
  const now = Number(years.today.slice(0, 4));
  const century = now - (now % 100);
  const fits = [century - 100, century, century + 100].flatMap((base) => {
    const year = base + Number(match[3]);
    if (year < now - 80 || year > now + 20) return [];
    const date = realDate(year, month, day);
    if (!date || (years.min && date < years.min) || (years.max && date > years.max)) return [];
    return [date];
  });
  return fits.length === 1 ? fits[0]! : null;
}

/** Where a date of birth's picker opens while nothing is chosen: thirty years before today. */
export function birthDateStart(today: ISODate): ISODate {
  return addMonths(today, -30 * 12);
}
