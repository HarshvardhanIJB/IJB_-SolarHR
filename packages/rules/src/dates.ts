import { RulesError } from './errors';

/**
 * Business dates are ISO `YYYY-MM-DD` strings in India time with no time of day. All arithmetic
 * is integer day counting (no `Date`, no time zones), so results never depend on the machine.
 */
export type BusinessDate = string;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function parseDate(text: string): { year: number; month: number; day: number } {
  const m = DATE.exec(text);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (year >= 1900 && year <= 2999 && month >= 1 && month <= 12) {
      if (day >= 1 && day <= daysInMonth(year, month)) return { year, month, day };
    }
  }
  throw new RulesError('INVALID_DATE', `"${String(text).slice(0, 40)}" is not a valid date.`);
}

export function isBusinessDate(text: unknown): text is BusinessDate {
  if (typeof text !== 'string') return false;
  try {
    parseDate(text);
    return true;
  } catch {
    return false;
  }
}

/** Days since 1970-01-01 (proleptic Gregorian), Howard Hinnant's days_from_civil. */
export function toEpochDay(text: BusinessDate): number {
  const { year, month, day } = parseDate(text);
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function fromEpochDay(days: number): BusinessDate {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function addDays(text: BusinessDate, days: number): BusinessDate {
  return fromEpochDay(toEpochDay(text) + days);
}

export function compareDates(a: BusinessDate, b: BusinessDate): -1 | 0 | 1 {
  const x = toEpochDay(a);
  const y = toEpochDay(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Inclusive day count of `from`..`to`. */
export function daysInclusive(from: BusinessDate, to: BusinessDate): number {
  return toEpochDay(to) - toEpochDay(from) + 1;
}

/** Same day-of-month `months` later; clamps to the last day when the month is shorter. */
export function monthDate(year: number, month: number, day: number | 'last'): BusinessDate {
  const last = daysInMonth(year, month);
  const d = day === 'last' ? last : Math.min(day, last);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function shiftMonth(
  year: number,
  month: number,
  offset: number,
): { year: number; month: number } {
  const index = year * 12 + (month - 1) + offset;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}
