import { RulesError } from './errors';
import type { FieldValue, ScalarKind } from './model';
import {
  HUNDRED,
  checkMoney,
  div,
  parseDecimal,
  rational,
  toDecimal,
  type Rational,
} from './rational';

/**
 * Runtime values shared by resolution and formulas.
 *  - money:  whole paise (bigint).
 *  - amount: exact, possibly fractional paise (Rational); must be rounded to become money.
 *  - number: exact dimensionless Rational (rates are fractions: 12 % = 3/25); `pct` marks a rate
 *            for display only.
 */
export type Value =
  | { readonly t: 'money'; readonly v: bigint }
  | { readonly t: 'amount'; readonly v: Rational }
  | { readonly t: 'number'; readonly v: Rational; readonly pct?: true }
  | { readonly t: 'boolean'; readonly v: boolean }
  | { readonly t: 'text'; readonly v: string }
  | { readonly t: 'date'; readonly v: string };

export type ValueType = Value['t'];

export const money = (paise: bigint): Value => ({ t: 'money', v: checkMoney(paise) });
export const amount = (paise: Rational): Value => ({ t: 'amount', v: paise });
export const num = (v: Rational): Value => ({ t: 'number', v });
export const rate = (v: Rational): Value => ({ t: 'number', v, pct: true });

/** Exact fraction from a percent string: "12" → 3/25. */
export function percentToRational(percent: string): Rational {
  return div(parseDecimal(percent, 6, 8), HUNDRED);
}

/** Parse a table cell or scalar text by kind. */
export function scalarFromText(kind: ScalarKind, text: string): Value {
  switch (kind) {
    case 'money':
      if (!/^-?\d{1,19}$/.test(text))
        throw new RulesError('INVALID_NUMBER', 'Expected integer paise.');
      return money(BigInt(text));
    case 'rate':
      return rate(percentToRational(text));
    case 'count':
      return num(parseDecimal(text, 18, 8));
    case 'date':
      return { t: 'date', v: text };
    case 'text':
      return { t: 'text', v: text };
    case 'boolean':
      return { t: 'boolean', v: text === 'true' };
  }
}

/** Runtime value of a scalar field; undefined for tables, calendars and formulas. */
export function scalarFromField(field: FieldValue): Value | undefined {
  switch (field.kind) {
    case 'money':
      return money(BigInt(field.paise));
    case 'rate':
      return rate(percentToRational(field.percent));
    case 'count':
      return num(parseDecimal(field.value, 18, 8));
    case 'date':
      return { t: 'date', v: field.value };
    case 'text':
      return { t: 'text', v: field.value };
    case 'boolean':
      return { t: 'boolean', v: field.value };
    default:
      return undefined;
  }
}

/** Indian digit grouping: 1234567 → "12,34,567". */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  let rest = digits.slice(0, -3);
  const groups: string[] = [];
  while (rest.length > 2) {
    groups.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest) groups.unshift(rest);
  return `${groups.join(',')},${last3}`;
}

/** "₹1,23,456.78"; fractional amounts show up to 4 decimals and "≈" when inexact. */
export function formatRupees(paise: Rational): string {
  const { text, exact } = toDecimal(div(paise, HUNDRED), 4, 2);
  const negative = text.startsWith('-');
  const [intPart = '0', frac = ''] = text.replace('-', '').split('.');
  return `${exact ? '' : '≈'}${negative ? '-' : ''}₹${groupIndian(intPart)}.${frac}`;
}

export function formatValue(value: Value): string {
  switch (value.t) {
    case 'money':
      return formatRupees(rational(value.v));
    case 'amount':
      return formatRupees(value.v);
    case 'number': {
      if (value.pct) {
        const { text, exact } = toDecimal(rational(value.v.n * 100n, value.v.d), 6);
        return `${exact ? '' : '≈'}${text}%`;
      }
      const { text, exact } = toDecimal(value.v, 6);
      return `${exact ? '' : '≈'}${text}`;
    }
    case 'boolean':
      return value.v ? 'true' : 'false';
    case 'text':
      return JSON.stringify(value.v);
    case 'date':
      return value.v;
  }
}
