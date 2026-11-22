import { MILLI_PER_DAY, countDays, formatDays, maxDate, minDate } from './dates';

/*
 * Payable days of one person for one period (ATT-09): what the payroll run reads. Pure and exact:
 * days are integers of thousandths (half a day is 500), never floats. Loss of pay comes from the
 * leave register (days dated inside the period, corrections dated inside it); late loss of pay and
 * earlier-period reversals are separate dated entries that point at the period their day belongs
 * to, so a closed period never changes after the fact.
 */

export interface LopEntry {
  id: string;
  workDate: string;
  milliDays: number;
}
export interface LopReversal {
  id: string;
  /** The day the reversed entry was for (it may lie in an earlier period). */
  originalWorkDate: string;
  /** The day the correction was made: always inside this period. */
  effectiveOn: string;
  milliDays: number;
}
export interface LateLop {
  id: string;
  /** The day (in an earlier closed period) the loss of pay is for. */
  workDate: string;
  milliDays: number;
}

export interface PayableInput {
  period: { from: string; to: string };
  /** The person's employment, as dates. `to` null: still employed. */
  employment: { from: string; to: string | null };
  /** Days that are working days for the person (their roster), over the period; employed ones are counted from it. */
  workingDays: readonly { date: string; working: boolean }[];
  /**
   * Loss of pay as the leave register has it now: entries for days of the period and every correction
   * made since the period began, whenever it was made (up to today). The calculation sorts them.
   */
  lop: { entries: readonly LopEntry[]; reversals: readonly LopReversal[] };
  /**
   * Corrections another period's current snapshot already carries (netted into it, or listed in it as
   * an earlier reversal). They are not counted again here.
   */
  carriedElsewhere?: ReadonlySet<string>;
  lateLop: readonly LateLop[];
  /** First day of the period a date belongs to (the period list lookup); null when unknown. */
  periodStartOf: (date: string) => string | null;
}

export interface PayableFigures {
  employedFrom: string;
  employedTo: string;
  joinedInPeriod: boolean;
  leftInPeriod: boolean;
  daysInPeriodMilli: number;
  daysEmployedMilli: number;
  workingDaysInPeriodMilli: number;
  workingDaysEmployedMilli: number;
  /**
   * Loss of pay for days of this period, net of every correction of those days that exists when the
   * figures are made, including one made after the last day but before the close.
   */
  lopMilli: number;
  /** Ids of the corrections netted into `lopMilli`: the snapshot records them so no later period counts them again. */
  nettedReversalIds: string[];
  paidDaysMilli: number;
  lateLop: { periodFrom: string; milliDays: number; adjustmentId: string }[];
  reversals: {
    periodFrom: string;
    milliDays: number;
    reversalId: string;
    originalWorkDate: string;
    effectiveOn: string;
  }[];
  issues: string[];
}

export function computePayableDays(input: PayableInput): PayableFigures {
  const { period } = input;
  const issues: string[] = [];
  const from = maxDate(period.from, input.employment.from);
  const to = input.employment.to === null ? period.to : minDate(period.to, input.employment.to);
  const employedDays = countDays(from, to);
  const employedFrom = employedDays > 0 ? from : period.from;
  const employedTo = employedDays > 0 ? to : period.from;
  const inEmployment = (date: string) => employedDays > 0 && date >= from && date <= to;

  let gross = 0;
  for (const entry of input.lop.entries) {
    if (entry.workDate < period.from || entry.workDate > period.to) continue;
    if (!inEmployment(entry.workDate)) {
      issues.push('lop_outside_employment');
      continue;
    }
    gross += entry.milliDays;
  }
  let reversedInside = 0;
  const netted: string[] = [];
  const earlier: PayableFigures['reversals'] = [];
  for (const r of input.lop.reversals) {
    if (input.carriedElsewhere?.has(r.id)) continue;
    if (r.originalWorkDate >= period.from && r.originalWorkDate <= period.to) {
      reversedInside += r.milliDays;
      netted.push(r.id);
    } else if (r.originalWorkDate < period.from) {
      // Taken back for an earlier period: it arrives in the period it was made in.
      if (r.effectiveOn < period.from || r.effectiveOn > period.to) continue;
      const periodFrom = input.periodStartOf(r.originalWorkDate);
      if (periodFrom === null) {
        issues.push('reversal_period_unknown');
        continue;
      }
      earlier.push({
        periodFrom,
        milliDays: r.milliDays,
        reversalId: r.id,
        originalWorkDate: r.originalWorkDate,
        effectiveOn: r.effectiveOn,
      });
    }
    // A correction of a later period's day belongs to that period.
  }
  let lop = Math.max(0, gross - reversedInside);
  const employedMilli = employedDays * MILLI_PER_DAY;
  if (lop > employedMilli) {
    issues.push('lop_exceeds_employed_days');
    lop = employedMilli;
  }
  const late: PayableFigures['lateLop'] = [];
  for (const l of input.lateLop) {
    const periodFrom = input.periodStartOf(l.workDate);
    if (periodFrom === null) {
      issues.push('late_lop_period_unknown');
      continue;
    }
    late.push({ periodFrom, milliDays: l.milliDays, adjustmentId: l.id });
  }
  late.sort(
    (a, b) =>
      a.periodFrom.localeCompare(b.periodFrom) || a.adjustmentId.localeCompare(b.adjustmentId),
  );
  earlier.sort(
    (a, b) => a.periodFrom.localeCompare(b.periodFrom) || a.reversalId.localeCompare(b.reversalId),
  );

  const working = input.workingDays.filter(
    (d) => d.working && d.date >= period.from && d.date <= period.to,
  );
  return {
    employedFrom,
    employedTo,
    joinedInPeriod: employedDays > 0 && input.employment.from > period.from,
    leftInPeriod:
      employedDays > 0 && input.employment.to !== null && input.employment.to < period.to,
    daysInPeriodMilli: countDays(period.from, period.to) * MILLI_PER_DAY,
    daysEmployedMilli: employedMilli,
    workingDaysInPeriodMilli: working.length * MILLI_PER_DAY,
    workingDaysEmployedMilli: working.filter((d) => inEmployment(d.date)).length * MILLI_PER_DAY,
    lopMilli: lop,
    nettedReversalIds: netted.sort(),
    paidDaysMilli: employedMilli - lop,
    lateLop: late,
    reversals: earlier,
    issues: [...new Set(issues)],
  };
}

/** The shape the payroll engine's `TimeInput` expects (`packages/payroll/src/input.ts`), as exact decimal strings. */
export interface TimeInputShape {
  lopDays: string;
  workingDays: { inPeriod: string; employed: string };
  lateLop: { periodFrom: string; days: string }[];
}

/**
 * Maps a snapshot row to the engine's `TimeInput` without recalculating anything. Late loss of pay is
 * summed per earlier period. Earlier-period reversals have no place in `TimeInput` (it takes only
 * non-negative loss of pay) and are returned by the register for the payroll run to pay back.
 */
export function toTimeInput(row: {
  lopMilli: number;
  workingDaysInPeriodMilli: number;
  workingDaysEmployedMilli: number;
  lateLop: readonly { periodFrom: string; milliDays: number }[];
}): TimeInputShape {
  const perPeriod = new Map<string, number>();
  for (const l of row.lateLop)
    perPeriod.set(l.periodFrom, (perPeriod.get(l.periodFrom) ?? 0) + l.milliDays);
  return {
    lopDays: formatDays(row.lopMilli),
    workingDays: {
      inPeriod: formatDays(row.workingDaysInPeriodMilli),
      employed: formatDays(row.workingDaysEmployedMilli),
    },
    lateLop: [...perPeriod.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([periodFrom, milli]) => ({ periodFrom, days: formatDays(milli) })),
  };
}
