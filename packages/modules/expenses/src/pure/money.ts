/*
 * Money as text, without floating point. Amounts are integer paise (bigint).
 */
function group(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** "12,34,567.89" (no symbol); a negative amount keeps a leading minus. */
export function inr(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  return `${negative ? '-' : ''}${group((abs / 100n).toString())}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** "1234567.89": plain decimal rupees, for the Tally file and spreadsheets. */
export function plainRupees(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** Reads "1234.56" or "1234" (rupees) as paise; refuses more than two decimals. */
export function parseRupees(text: string): bigint {
  const match = /^(-?)(\d{1,16})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/,/g, ''));
  if (!match) throw new RangeError('Not an amount in rupees');
  const [, sign, whole, fraction] = match as unknown as [
    string,
    string,
    string,
    string | undefined,
  ];
  const value = BigInt(whole) * 100n + BigInt((fraction ?? '').padEnd(2, '0') || '0');
  return sign ? -value : value;
}

/** Reads paise from digits (the form amounts travel in between browser and server). */
export function parsePaise(text: string): bigint {
  if (!/^-?\d{1,18}$/.test(text)) throw new RangeError('Not an amount in paise');
  return BigInt(text);
}

export const sum = (values: Iterable<bigint>): bigint => {
  let total = 0n;
  for (const v of values) total += v;
  return total;
};

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sept',
  'Oct',
  'Nov',
  'Dec',
];

/** "30 Sep 2026" from "2026-09-30" (never through a Date: no zone can move it). */
export function dayFirst(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

const toDays = (date: string): number => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
};

/** Whole days from `a` to `b` (b later: positive). */
export const daysBetween = (a: string, b: string): number => toDays(b) - toDays(a);

export const monthOf = (date: string): string => date.slice(0, 7);
