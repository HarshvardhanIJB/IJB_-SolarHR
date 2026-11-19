/**
 * Employment window, salary segments and payable days. Day counts are exact rationals; the
 * engine never rounds a day count (rounding of money happens in the policy `prorate` formula).
 */
import {
  ZERO,
  add,
  addDays,
  cmp,
  daysInclusive,
  mul,
  parseDate,
  parseDecimal,
  rational,
  sub,
  toDecimal,
  type BusinessDate,
  type Rational,
} from '@solarhr/rules';
import type { EmployeeInput, PayPeriod, PeriodInput, SalaryVersion } from './input';
import { PayrollAbort, issue } from './issues';
import type { Issue } from './output';

export interface Window {
  readonly from: BusinessDate;
  readonly to: BusinessDate;
  readonly days: number;
}

export function employmentWindow(
  period: PayPeriod,
  employment: EmployeeInput['employment'],
): Window | null {
  const from = employment.joiningDate > period.from ? employment.joiningDate : period.from;
  const exit = employment.exitDate;
  const to = exit !== undefined && exit < period.to ? exit : period.to;
  if (to < from) return null;
  return { from, to, days: daysInclusive(from, to) };
}

export interface SalarySegment extends Window {
  readonly version: SalaryVersion;
  /** Share of the employment window (days / window days). */
  readonly share: Rational;
}

/** Salary versions in force during the window, each cut to the part of the window it covers. */
export function salarySegments(salary: readonly SalaryVersion[], window: Window): SalarySegment[] {
  const sorted = [...salary].sort((a, b) =>
    a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0,
  );
  const out: SalarySegment[] = [];
  sorted.forEach((version, i) => {
    const next = sorted[i + 1];
    const vFrom = version.effectiveFrom;
    const vTo = next ? addDays(next.effectiveFrom, -1) : window.to;
    const from = vFrom > window.from ? vFrom : window.from;
    const to = vTo < window.to ? vTo : window.to;
    if (to < from) return;
    const days = daysInclusive(from, to);
    out.push({ from, to, days, version, share: rational(BigInt(days), BigInt(window.days)) });
  });
  if (out.length === 0 || out[0]?.from !== window.from) {
    throw new PayrollAbort(
      issue('NO_SALARY_FOR_PERIOD', 'blocking', { from: window.from, to: window.to }),
    );
  }
  return out;
}

export interface Days {
  readonly basis: Rational;
  readonly payable: Rational;
  readonly lop: Rational;
}

export const dec = (text: string): Rational => parseDecimal(text, 6, 4);

/** Exact decimal text of a day count, for facts and formula explain. */
export function daysText(r: Rational): string {
  return toDecimal(r, 8).text;
}

/**
 * Basis and payable days by the policy method:
 *  - calendar_days: basis = days in the period; payable = employed days − LOP.
 *  - fixed_days(N): basis = N; payable = N − days not employed − LOP.
 *  - working_days:  basis = working days in the period; payable = working days employed − LOP.
 * Payable days never go below zero (LOP_EXCEEDS_PAYABLE_DAYS warning).
 */
export function payableDays(
  input: PeriodInput,
  window: Window,
  extraLop: Rational,
  issues: Issue[],
): Days {
  const lop = add(dec(input.time.lopDays), extraLop);
  const periodDays = BigInt(daysInclusive(input.period.from, input.period.to));
  const employed = rational(BigInt(window.days));
  let basis: Rational;
  let available: Rational;
  const method = input.policy.proration;
  switch (method.method) {
    case 'calendar_days':
      basis = rational(periodDays);
      available = employed;
      break;
    case 'fixed_days': {
      basis = rational(BigInt(method.days));
      const notEmployed = sub(rational(periodDays), employed);
      available = sub(basis, notEmployed);
      if (cmp(available, ZERO) < 0) available = ZERO;
      break;
    }
    case 'working_days': {
      const wd = input.time.workingDays;
      if (!wd) {
        throw new PayrollAbort(
          issue('MISSING_INPUT', 'blocking', { field: 'time.workingDays', method: 'working_days' }),
        );
      }
      basis = dec(wd.inPeriod);
      available = dec(wd.employed);
      break;
    }
  }
  let payable = sub(available, lop);
  if (cmp(payable, ZERO) < 0) {
    issues.push(
      issue('LOP_EXCEEDS_PAYABLE_DAYS', 'warning', {
        lopDays: daysText(lop),
        availableDays: daysText(available),
      }),
    );
    payable = ZERO;
  }
  return { basis, payable, lop };
}

/** Payable days falling in a salary segment (split by its share of the window). */
export function segmentPayable(days: Days, segment: SalarySegment): Rational {
  return mul(days.payable, segment.share);
}

/** Calendar months after the month of `from` up to and including the month of `until`. */
export function monthsAfter(from: BusinessDate, until: BusinessDate): number {
  const a = parseDate(from);
  const b = parseDate(until);
  return b.year * 12 + b.month - (a.year * 12 + a.month);
}
