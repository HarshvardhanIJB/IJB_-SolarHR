import { addDays, daysInMonth, isBusinessDate, monthDate, parseDate } from '@solarhr/rules';

/*
 * The pay calendar. A pay month is a calendar month. Which attendance period supplies a person's
 * loss of pay is a rule of the pay group: the period whose last day falls in the pay month (the
 * usual cut-off cycle, for example 26th to 25th) or the one whose first day does. Days of the pay
 * month after the attendance period's last day are paid as present; whatever turns out wrong is
 * corrected later as late loss of pay or as a reversal, which period close already produces.
 */

export type PayDateRule =
  | { kind: 'last_day' }
  | { kind: 'day_of_month'; day: number }
  | { kind: 'days_after_end'; days: number };

export type AttendanceRule = 'period_ending_in_month' | 'period_starting_in_month';

/** A pay month as `YYYY-MM`. */
export type PayMonth = string;

const MONTH = /^(\d{4})-(\d{2})$/;

export function isPayMonth(text: unknown): text is PayMonth {
  if (typeof text !== 'string') return false;
  const m = MONTH.exec(text);
  return (
    !!m && Number(m[1]) >= 1900 && Number(m[1]) <= 2999 && Number(m[2]) >= 1 && Number(m[2]) <= 12
  );
}

export const monthOf = (date: string): PayMonth => date.slice(0, 7);

export function addMonths(month: PayMonth, n: number): PayMonth {
  const m = MONTH.exec(month);
  if (!m) throw new RangeError(`"${month}" is not a pay month`);
  const index = Number(m[1]) * 12 + (Number(m[2]) - 1) + n;
  const year = Math.floor(index / 12);
  return `${String(year).padStart(4, '0')}-${String((((index % 12) + 12) % 12) + 1).padStart(2, '0')}`;
}

/** Whole months from `a` to `b` (negative when b is earlier). */
export function monthsBetween(a: PayMonth, b: PayMonth): number {
  const x = MONTH.exec(a);
  const y = MONTH.exec(b);
  if (!x || !y) throw new RangeError('not a pay month');
  return Number(y[1]) * 12 + Number(y[2]) - (Number(x[1]) * 12 + Number(x[2]));
}

export interface PayPeriodDates {
  from: string;
  to: string;
}

/** First and last day of a pay month. */
export function payPeriodOf(month: PayMonth): PayPeriodDates {
  const m = MONTH.exec(month);
  if (!m) throw new RangeError(`"${month}" is not a pay month`);
  const year = Number(m[1]);
  const mo = Number(m[2]);
  return { from: monthDate(year, mo, 1), to: monthDate(year, mo, daysInMonth(year, mo)) };
}

/** The day a period is paid on, by the group's rule (never before the period's last day for `last_day`). */
export function payDateFor(rule: PayDateRule, period: PayPeriodDates): string {
  switch (rule.kind) {
    case 'last_day':
      return period.to;
    case 'day_of_month': {
      const { year, month } = parseDate(period.to);
      return monthDate(year, month, rule.day);
    }
    case 'days_after_end':
      return addDays(period.to, rule.days);
  }
}

export function payDateRuleOf(row: {
  payDateKind: string;
  payDateValue: number | null;
}): PayDateRule {
  if (row.payDateKind === 'day_of_month' && row.payDateValue !== null)
    return { kind: 'day_of_month', day: row.payDateValue };
  if (row.payDateKind === 'days_after_end' && row.payDateValue !== null)
    return { kind: 'days_after_end', days: row.payDateValue };
  return { kind: 'last_day' };
}

/** The pay month that pays the loss of pay of an attendance period. */
export function payMonthOfAttendance(
  period: { from: string; to: string },
  rule: AttendanceRule,
): PayMonth {
  return monthOf(rule === 'period_ending_in_month' ? period.to : period.from);
}

/** The attendance periods a pay month reads (normally exactly one). */
export function attendancePeriodsFor<T extends { from: string; to: string }>(
  candidates: readonly T[],
  month: PayMonth,
  rule: AttendanceRule,
): T[] {
  return candidates
    .filter((c) => payMonthOfAttendance(c, rule) === month)
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

/** Days of the pay month that lie after the attendance period's last day: they are paid as present. */
export function daysAfterCutOff(pay: PayPeriodDates, attendance: { to: string }): number {
  if (attendance.to >= pay.to) return 0;
  const start = attendance.to < pay.from ? pay.from : addDays(attendance.to, 1);
  return daysBetween(start, pay.to);
}

function daysBetween(from: string, to: string): number {
  let n = 0;
  let d = from;
  while (d <= to) {
    n += 1;
    d = addDays(d, 1);
  }
  return n;
}

/** The tax year containing a date, from the tax year's first and last day as the pack states them. */
export function inTaxYear(date: string, year: { start: string; end: string }): boolean {
  return date >= year.start && date <= year.end;
}

/**
 * The first day of the half of the tax year containing a date (two halves of six months), for the
 * professional-tax states whose basis is the half-year.
 */
export function halfYearStart(date: string, taxYearStart: string): string {
  const target = monthOf(date);
  let first = monthOf(taxYearStart);
  // Walk back to the tax year that contains the date, then pick the half.
  let offset = monthsBetween(first, target);
  while (offset < 0) {
    first = addMonths(first, -12);
    offset = monthsBetween(first, target);
  }
  offset = offset % 12;
  const half = offset >= 6 ? 6 : 0;
  const base = addMonths(monthOf(date), -(offset - half));
  return `${base}-01`;
}

export const isDate = isBusinessDate;
