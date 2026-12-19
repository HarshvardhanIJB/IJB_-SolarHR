/**
 * Display formatting. Money is integer paise (bigint) everywhere; these helpers only format it.
 * Rounding for calculations comes from packages/rules, never from here.
 */

export type Paise = bigint;

const PAISE_PER_RUPEE = 100n;

function groupFormatter(locale: string) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
}

export interface FormatMoneyOptions {
  locale?: string;
  /** Show paise (".50"). Default: only when non-zero. */
  paise?: 'always' | 'auto' | 'never';
  /** Prefix with the rupee sign. Default true. */
  symbol?: boolean;
  /** Compact form for tiles: ₹12.4 L, ₹3.1 Cr. */
  compact?: boolean;
}

/** Format integer paise as Indian rupees with Indian digit grouping (₹12,34,567.50). */
export function formatMoney(value: Paise | number, options: FormatMoneyOptions = {}): string {
  const { locale = 'en-IN', paise = 'auto', symbol = true, compact = false } = options;
  const amount = typeof value === 'bigint' ? value : BigInt(Math.round(value));
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const rupees = abs / PAISE_PER_RUPEE;
  const fraction = abs % PAISE_PER_RUPEE;
  const sign = negative ? '−' : '';
  const prefix = symbol ? '₹' : '';

  if (compact) return sign + prefix + formatCompactRupees(rupees, locale);

  const whole = groupFormatter(locale).format(rupees);
  const showFraction = paise === 'always' || (paise === 'auto' && fraction !== 0n);
  const frac = showFraction ? '.' + fraction.toString().padStart(2, '0') : '';
  return sign + prefix + whole + frac;
}

/** ₹12.4 L / ₹3.12 Cr / ₹84,500 — for stat tiles where width is tight. */
function formatCompactRupees(rupees: bigint, locale: string): string {
  const crore = 10_000_000n;
  const lakh = 100_000n;
  const fmt = (n: bigint, unit: bigint, suffix: string) => {
    // One decimal place, truncated toward zero, using integer arithmetic only.
    const tenths = (n * 10n) / unit;
    const whole = tenths / 10n;
    const dec = tenths % 10n;
    return `${groupFormatter(locale).format(whole)}${dec === 0n ? '' : '.' + dec.toString()} ${suffix}`;
  };
  if (rupees >= crore) return fmt(rupees, crore, 'Cr');
  if (rupees >= lakh) return fmt(rupees, lakh, 'L');
  return groupFormatter(locale).format(rupees);
}

/** Parse user input like "12,34,567.5" into paise. Returns null when not a valid amount. */
export function parseMoney(input: string): Paise | null {
  const cleaned = input.replace(/[₹,\s]/g, '').replace(/^−/, '-');
  if (cleaned === '' || cleaned === '-') return null;
  const match = /^(-?)(\d*)(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!match) return null;
  const [, neg = '', whole = '', frac = ''] = match;
  if (whole === '' && frac === '') return null;
  const paise = BigInt(whole || '0') * PAISE_PER_RUPEE + BigInt((frac + '00').slice(0, 2));
  return neg ? -paise : paise;
}

/** Integer with grouping (12,34,567). */
export function formatCount(value: number | bigint, locale = 'en-IN'): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
}

/** Percent from a ratio (0.125 → "12.5%"). */
export function formatPercent(ratio: number, locale = 'en-IN', digits = 1): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: digits,
  }).format(ratio);
}

/**
 * The locale a date is written in. The app's English (`en`) is Indian English: day before month.
 * Anything that prints a day of a month passes the app locale through this.
 */
export function dateLocale(locale: string): string {
  return locale === 'en' ? 'en-IN' : locale;
}

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The one spelling of a short month: "Sept" for September, whatever the ICU data of the runtime
 * says (Node and Chromium differ: "Sep" or "Sept"). Every other month is as the locale writes it.
 */
function spellMonths(parts: Intl.DateTimeFormatPart[]): string {
  return parts.map((p) => (p.type === 'month' && p.value === 'Sep' ? 'Sept' : p.value)).join('');
}

/**
 * 19 Nov 2026. A calendar date ("2026-11-19") has no time zone: it is read as UTC midnight and
 * written in UTC, so it is the same day in every zone. Instants are written in the viewer's zone.
 * September is always "Sept" (see `spellMonths`).
 */
export function formatDate(
  date: Date | string,
  locale = 'en-IN',
  style: 'short' | 'medium' | 'long' = 'medium',
): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const opts: Intl.DateTimeFormatOptions =
    style === 'short'
      ? { day: 'numeric', month: 'short' }
      : style === 'long'
        ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }
        : { day: 'numeric', month: 'short', year: 'numeric' };
  const calendarDate = typeof date === 'string' && CALENDAR_DATE.test(date);
  return spellMonths(
    new Intl.DateTimeFormat(dateLocale(locale), {
      ...opts,
      ...(calendarDate ? { timeZone: 'UTC' } : {}),
    }).formatToParts(d),
  );
}

/**
 * The month of a calendar date or of "2026-10": "Oct 2026", or "October 2026" when `long`. Written
 * in UTC, so the same month in every zone; September is "Sept".
 */
export function formatMonth(date: string, locale = 'en-IN', long = false): string {
  const [year, month] = date.split('-').map(Number) as [number, number];
  return spellMonths(
    new Intl.DateTimeFormat(dateLocale(locale), {
      month: long ? 'long' : 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).formatToParts(new Date(Date.UTC(year, month - 1, 1))),
  );
}

/** The name of month 1–12 on its own ("Oct", or "October" when `long`); September is "Sept". */
export function formatMonthName(month: number, locale = 'en-IN', long = false): string {
  return spellMonths(
    new Intl.DateTimeFormat(dateLocale(locale), {
      month: long ? 'long' : 'short',
      timeZone: 'UTC',
    }).formatToParts(new Date(Date.UTC(2000, month - 1, 1))),
  );
}

/** Initials for avatars: "Aarav Mehta" → "AM". */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** Stable tint index 1–8 from a string, so a person keeps the same avatar colour everywhere. */
export function tintFor(seed: string): 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return ((h % 8) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
}
