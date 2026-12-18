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
