import type { GoalUnit } from '../constants';

/*
 * How a goal's numbers are typed and shown. Values are whole units as text (paise for an amount):
 * what a person types is turned into that text here, never into a float.
 */

/** "1200.5" rupees to "120050" paise, "12" percent or count to "12"; null when it is not a valid number of the unit. */
export function parseGoalValue(unit: GoalUnit, input: string): string | null {
  const t = input.trim().replace(/,/g, '');
  if (unit !== 'amount') return /^-?\d{1,12}$/.test(t) ? String(BigInt(t)) : null;
  const m = /^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const paise = BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0') || '0');
  return String(m[1] === '-' ? -paise : paise);
}

/** The text a person types for a stored value: paise back to rupees (no grouping, no symbol). */
export function editableGoalValue(unit: GoalUnit, stored: string): string {
  if (unit !== 'amount') return stored;
  const n = BigInt(stored);
  const abs = n < 0n ? -n : n;
  const whole = abs / 100n;
  const cents = abs % 100n;
  return `${n < 0n ? '-' : ''}${whole}${cents === 0n ? '' : `.${String(cents).padStart(2, '0')}`}`;
}

/** Digits of an Indian-grouped whole number (12,34,567). */
export function groupIndian(whole: string): string {
  const negative = whole.startsWith('-');
  const digits = negative ? whole.slice(1) : whole;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  const grouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${rest ? `${grouped},` : ''}${last3}`;
}

/** A stored value for display: "42%", "1,200", "₹12,000.50". */
export function formatGoalValue(unit: GoalUnit, stored: string): string {
  if (unit === 'percent') return `${stored}%`;
  if (unit === 'count') return groupIndian(stored);
  const n = BigInt(stored);
  const abs = n < 0n ? -n : n;
  const whole = groupIndian(String(abs / 100n));
  const cents = String(abs % 100n).padStart(2, '0');
  return `${n < 0n ? '-' : ''}₹${whole}${cents === '00' ? '' : `.${cents}`}`;
}
