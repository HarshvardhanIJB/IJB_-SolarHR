/*
 * Money as text, without floating point. Amounts are integer paise (bigint). Indian digit grouping
 * (12,34,567) is applied here for files and papers; screens use the design system's money display.
 */

function group(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** "12,34,567.89" (no symbol); negative amounts keep a leading minus. */
export function inr(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  return `${negative ? '-' : ''}${group((abs / 100n).toString())}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** "1234567.89": plain decimal rupees, for bank files and spreadsheets. */
export function plainRupees(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** Digits of a non-negative paise amount ("123456" for 1,234.56). */
export function paiseDigits(paise: bigint): string {
  if (paise < 0n) throw new RangeError('A payment cannot be negative');
  return paise.toString();
}

/** Reads paise from a text of digits (the form amounts travel in); refuses anything else. */
export function parsePaise(text: string): bigint {
  if (!/^-?\d{1,18}$/.test(text)) throw new RangeError('Not an amount in paise');
  return BigInt(text);
}

/** Reads "1234.56" or "1234" (rupees) as paise; refuses more than two decimals. */
export function parseRupees(text: string): bigint {
  const match = /^(-?)(\d{1,16})(?:\.(\d{1,2}))?$/.exec(text.trim());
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

/** Sum of paise amounts. */
export const sum = (values: Iterable<bigint>): bigint => {
  let total = 0n;
  for (const v of values) total += v;
  return total;
};
