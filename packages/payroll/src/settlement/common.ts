/**
 * Shared pieces of the separation calculations (WP-37): service length on calendar dates, explain
 * blocks for plain facts, and issues with stable codes. Pure: no clock, no floats.
 */
import {
  addDays,
  daysInMonth,
  parseDate,
  shiftMonth,
  toDecimal,
  toEpochDay,
  type BusinessDate,
  type ExplainStep,
  type Rational,
  type Value,
} from '@solarhr/rules';
import type { ExplainBlock } from '../output';

const pad = (n: number) => String(n).padStart(2, '0');

/** Completed service between the first and the last day of employment, both counted. */
export interface ServiceLength {
  readonly from: BusinessDate;
  readonly to: BusinessDate;
  /** Whole calendar months completed. */
  readonly months: number;
  readonly completedYears: number;
  /** Whole months beyond the completed years (0–11). */
  readonly extraMonths: number;
  /** Days beyond the last whole month (not counted by the packs; shown in the explanation). */
  readonly extraDays: number;
}

function plusMonths(from: BusinessDate, months: number): BusinessDate {
  const a = parseDate(from);
  const m = shiftMonth(a.year, a.month, months);
  const day = a.day < daysInMonth(m.year, m.month) ? a.day : daysInMonth(m.year, m.month);
  return `${m.year}-${pad(m.month)}-${pad(day)}`;
}

/**
 * Service from `from` to `to` inclusive. A month is complete when the same day of the next month
 * is reached (31 Jan → 28 Feb counts a month: the day is clamped to the month's last day).
 */
export function serviceLength(from: BusinessDate, to: BusinessDate): ServiceLength {
  if (to < from) return { from, to, months: 0, completedYears: 0, extraMonths: 0, extraDays: 0 };
  const end = addDays(to, 1);
  const a = parseDate(from);
  const b = parseDate(end);
  let months = (b.year - a.year) * 12 + (b.month - a.month);
  while (months > 0 && plusMonths(from, months) > end) months -= 1;
  const anchor = plusMonths(from, months);
  const extraDays = toEpochDay(end) - toEpochDay(anchor);
  const extraMonths = months % 12;
  return {
    from,
    to,
    months,
    completedYears: (months - extraMonths) / 12,
    extraMonths,
    extraDays,
  };
}

export const decimalText = (r: Rational, places = 4): string => toDecimal(r, places).text;

/** A number value's decimal text (rates and counts from the packs). */
export function numberText(value: Value | undefined, places = 4): string {
  if (!value) return '0';
  if (value.t === 'number' || value.t === 'amount') return decimalText(value.v, places);
  if (value.t === 'money') return String(value.v);
  if (value.t === 'boolean') return value.v ? 'true' : 'false';
  return String(value.v);
}

export function moneyValue(value: Value | undefined): bigint {
  if (!value) return 0n;
  if (value.t === 'money') return value.v;
  return 0n;
}

export function boolValue(value: Value | undefined): boolean {
  return value?.t === 'boolean' ? value.v : false;
}

/** One explain block of plain facts (no rule read): `name = value` lines. */
export function factsBlock(
  title: string,
  facts: readonly [name: string, value: string | bigint | boolean][],
  params?: Readonly<Record<string, string>>,
): ExplainBlock {
  const steps: ExplainStep[] = facts.map(([text, v]) => {
    const raw: Value =
      typeof v === 'bigint'
        ? { t: 'money', v }
        : typeof v === 'boolean'
          ? { t: 'boolean', v }
          : { t: 'text', v };
    return { depth: 0, text, value: typeof v === 'bigint' ? rupees(v) : String(v), raw };
  });
  return { title, ...(params ? { params } : {}), steps };
}

/** ₹ with Indian digit grouping, two decimals (display inside explanations only). */
export function rupees(paise: bigint): string {
  const neg = paise < 0n;
  const a = neg ? -paise : paise;
  const whole = (a / 100n).toString();
  const frac = String(a % 100n).padStart(2, '0');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${neg ? '-' : ''}₹${grouped}.${frac}`;
}

export type SettlementIssueCode =
  | 'RULE_MISSING'
  | 'RULE_EVALUATION_FAILED'
  | 'POLICY_FORMULA_INVALID'
  | 'NO_WAGE_BASE'
  | 'ENGINE_BLOCKED'
  | 'NEGATIVE_NET'
  | 'RECOVERABLE'
  | 'BONUS_DAYS_SHORT'
  | 'BONUS_ABOVE_WAGE'
  | 'INVALID_INPUT'
  | 'PAID_MONTH_UNBALANCED'
  | 'GRATUITY_FORFEITED'
  | 'GRATUITY_NOT_ELIGIBLE'
  | 'HELD_SALARY';

export interface SettlementIssue {
  readonly code: SettlementIssueCode;
  readonly severity: 'info' | 'warning' | 'blocking';
  readonly params: Readonly<Record<string, string>>;
}

export const settlementIssue = (
  code: SettlementIssueCode,
  severity: SettlementIssue['severity'],
  params: Record<string, string> = {},
): SettlementIssue => ({ code, severity, params });

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : 'unknown';
}

export const uniqSorted = (ids: readonly string[]): string[] => [...new Set(ids)].sort();
