import { addDays, daysBetween, eachDate, maxDate, minDate, monthEnd, monthStart } from './dates';
import type { ExplanationStep } from './types';
import { leaveYearOf, type YearStarts } from './year';

/*
 * Leave accrual as a pure function: no database, no clock, no rule lookups. The caller resolves the
 * policy for the person's grade and leave type into segments (one per stretch of days under one set
 * of rule versions, so a rule or grade change in the middle of a period is two segments) and gets
 * back the amount to credit with the reasons, each carrying the rule version ids it read.
 *
 * Amount of a period = for each segment, annual days x months in the period / 12 x (days the person
 * was employed and eligible in the segment / days in the period), added up, rounded as the policy
 * says, then limited by the cap. Everything is exact integer arithmetic in thousandths of a day.
 */

export const FREQUENCIES = ['monthly', 'quarterly', 'yearly'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const PRORATIONS = ['daily', 'full_period_only'] as const;
export type Proration = (typeof PRORATIONS)[number];
export const ROUNDINGS = [
  'none',
  'nearest_half',
  'down_half',
  'nearest_whole',
  'down_whole',
] as const;
export type Rounding = (typeof ROUNDINGS)[number];

export interface AccrualPeriod {
  from: string;
  to: string;
  months: number;
}

/** The period (month, or quarter or year of the leave year) that contains a date. */
export function periodOf(
  frequency: Frequency,
  date: string,
  starts: YearStarts = 1,
): AccrualPeriod {
  if (frequency === 'monthly') return { from: monthStart(date), to: monthEnd(date), months: 1 };
  const year = leaveYearOf(date, starts);
  // A year cut short by a change of first month has shorter periods, credited for their months only.
  const months = (from: string, to: string) =>
    Number(to.slice(0, 4)) * 12 +
    Number(to.slice(5, 7)) -
    (Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7))) +
    1;
  if (frequency === 'quarterly') {
    let from = year.from;
    let to = minDate(monthEnd(addDays(from, 75)), year.to);
    while (to < date) {
      from = addDays(to, 1);
      to = minDate(monthEnd(addDays(from, 75)), year.to);
    }
    return { from, to, months: months(from, to) };
  }
  return { from: year.from, to: year.to, months: months(year.from, year.to) };
}

/** Every period of a frequency that starts between two dates (both included). */
export function periodsStartingBetween(
  frequency: Frequency,
  from: string,
  to: string,
  starts: YearStarts = 1,
): AccrualPeriod[] {
  const out: AccrualPeriod[] = [];
  let cursor = periodOf(frequency, from, starts);
  if (cursor.from < from) cursor = periodOf(frequency, addDays(cursor.to, 1), starts);
  while (cursor.from <= to) {
    out.push(cursor);
    cursor = periodOf(frequency, addDays(cursor.to, 1), starts);
  }
  return out;
}

/** The policy for one stretch of days of a period, already read from the rules for the person's grade. */
export interface PolicySegment {
  from: string;
  to: string;
  /** False when the leave type does not accrue, or the grade is not eligible. */
  eligible: boolean;
  /** Entitlement per year, in thousandths of a day. */
  annualMilli: number;
  /** Days of service before the leave starts to accrue. */
  minServiceDays: number;
  proration: Proration;
  rounding: Rounding;
  /** Highest balance accrual may reach, in thousandths of a day; 0 = no cap. */
  capMilli: number;
  versionIds: string[];
}

export interface AccrualInput {
  period: AccrualPeriod;
  /** First day of employment. */
  joinDate: string;
  /** Last day of employment, when known. */
  exitDate: string | null;
  segments: readonly PolicySegment[];
  /** The balance before this credit, for the cap. */
  balanceMilli: number;
  /** Days on which accrual is stopped (long leave without pay). */
  paused?: ReadonlySet<string>;
}

export interface AccrualResult {
  milli: number;
  explanation: ExplanationStep[];
  versionIds: string[];
}

const big = BigInt;

/** Rounds num/den to a multiple of `step` (step 1 = to the nearest thousandth). */
function roundTo(num: bigint, den: bigint, step: number, mode: 'nearest' | 'down'): number {
  const unit = den * big(step);
  const q = mode === 'down' ? num / unit : (2n * num + unit) / (2n * unit);
  return Number(q) * step;
}

/** `num / den` thousandths of a day, rounded as the policy says. */
export function applyRounding(num: bigint, den: bigint, rounding: Rounding): number {
  switch (rounding) {
    case 'none':
      return roundTo(num, den, 1, 'nearest');
    case 'nearest_half':
      return roundTo(num, den, 500, 'nearest');
    case 'down_half':
      return roundTo(num, den, 500, 'down');
    case 'nearest_whole':
      return roundTo(num, den, 1000, 'nearest');
    case 'down_whole':
      return roundTo(num, den, 1000, 'down');
  }
}

export function accrueForPeriod(input: AccrualInput): AccrualResult {
  const { period, joinDate, exitDate } = input;
  const periodDays = daysBetween(period.from, period.to) + 1;
  const explanation: ExplanationStep[] = [];
  const versionIds = new Set<string>();
  const empty = (): AccrualResult => ({ milli: 0, explanation, versionIds: [...versionIds] });

  if (input.segments.length === 0) {
    explanation.push({
      code: 'accrual.no_policy',
      params: { from: period.from, to: period.to },
      versionIds: [],
    });
    return empty();
  }
  const employedFrom = maxDate(joinDate, period.from);
  const employedTo = exitDate ? minDate(exitDate, period.to) : period.to;
  if (employedFrom > employedTo) {
    explanation.push({
      code: exitDate && exitDate < period.from ? 'accrual.left' : 'accrual.not_joined',
      params: { joinDate, exitDate },
      versionIds: [],
    });
    return empty();
  }

  let numerator = 0n;
  let eligibleDaysTotal = 0;
  let annualShown = 0;
  let waitingUntil = null as string | null;
  let lastSegment = input.segments[input.segments.length - 1]!;
  for (const segment of input.segments) {
    const from = maxDate(segment.from, period.from);
    const to = minDate(segment.to, period.to);
    if (from > to) continue;
    lastSegment = segment;
    for (const id of segment.versionIds) versionIds.add(id);
    if (!segment.eligible) {
      explanation.push({
        code: 'accrual.not_eligible',
        params: { from, to },
        versionIds: segment.versionIds,
      });
      continue;
    }
    const eligibleFrom = addDays(joinDate, segment.minServiceDays);
    if (eligibleFrom > from)
      waitingUntil = waitingUntil && waitingUntil > eligibleFrom ? waitingUntil : eligibleFrom;
    const start = maxDate(maxDate(from, employedFrom), eligibleFrom);
    const end = minDate(to, employedTo);
    const inRange = start <= end ? daysBetween(start, end) + 1 : 0;
    const stopped =
      inRange > 0 && input.paused
        ? eachDate(start, end).filter((d) => input.paused!.has(d)).length
        : 0;
    if (stopped > 0) {
      explanation.push({
        code: 'accrual.paused',
        params: { from: start, to: end, days: stopped },
        versionIds: segment.versionIds,
      });
    }
    const eligibleDays = inRange - stopped;
    const segmentDays = daysBetween(from, to) + 1;
    if (segment.proration === 'full_period_only' && eligibleDays < segmentDays) {
      explanation.push({
        code: 'accrual.full_period_required',
        params: { from, to },
        versionIds: segment.versionIds,
      });
      continue;
    }
    if (eligibleDays === 0) continue;
    numerator += big(segment.annualMilli) * big(period.months) * big(eligibleDays);
    eligibleDaysTotal += eligibleDays;
    annualShown = segment.annualMilli;
  }

  if (waitingUntil !== null) {
    explanation.push({
      code: 'accrual.waiting',
      params: { eligibleFrom: waitingUntil },
      versionIds: lastSegment.versionIds,
    });
  }
  if (eligibleDaysTotal === 0) return empty();

  const denominator = 12n * big(periodDays);
  const exact = numerator / denominator;
  explanation.push({
    code: 'accrual.base',
    params: {
      annualMilli: annualShown,
      months: period.months,
      eligibleDays: eligibleDaysTotal,
      periodDays,
    },
    versionIds: [...versionIds],
  });
  if (eligibleDaysTotal < periodDays) {
    explanation.push({
      code: joinDate > period.from ? 'accrual.joined_mid_period' : 'accrual.part_period',
      params: { joinDate, exitDate, eligibleDays: eligibleDaysTotal, periodDays },
      versionIds: [...versionIds],
    });
  }

  let milli = applyRounding(numerator, denominator, lastSegment.rounding);
  if (milli !== Number(exact) && lastSegment.rounding !== 'none') {
    explanation.push({
      code: 'accrual.rounded',
      params: { rounding: lastSegment.rounding, fromMilli: Number(exact), toMilli: milli },
      versionIds: lastSegment.versionIds,
    });
  }

  if (lastSegment.capMilli > 0) {
    const room = Math.max(0, lastSegment.capMilli - input.balanceMilli);
    if (milli > room) {
      explanation.push({
        code: 'accrual.capped',
        params: {
          capMilli: lastSegment.capMilli,
          balanceMilli: input.balanceMilli,
          creditedMilli: room,
        },
        versionIds: lastSegment.versionIds,
      });
      milli = room;
    }
  }
  return { milli, explanation, versionIds: [...versionIds] };
}
