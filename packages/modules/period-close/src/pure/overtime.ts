/*
 * Overtime from daily records (ATT-07). Pure: the daily figures and the company policy come in,
 * the counted minutes come out. Overtime is worked time beyond the expected time on a working day;
 * work on a weekly off or a holiday is the holiday-work claim, never overtime. No rate, minimum or
 * eligibility is chosen here: the policy (a rule-pack reading) supplies each one. Money is not
 * produced: payroll prices the hours with the statutory formula.
 */

import { addDays, eachDate, monthOf, yearOf } from './dates';

export type RoundingMode = 'down' | 'nearest' | 'up';

export interface OvertimePolicy {
  /** Whether the grade earns overtime at all. */
  eligible: boolean;
  /** Overtime beyond the expected time counts only when it reaches this many minutes in a day. */
  minMinutes: number;
  /** Counted minutes are rounded to a multiple of this (0 or 1: no rounding). */
  roundingMinutes: number;
  roundingMode: RoundingMode;
  /** Whether the reporting manager has to approve before the minutes count. */
  needsApproval: boolean;
  versionIds: readonly string[];
}

export interface OvertimeDayInput {
  date: string;
  dayType: 'working' | 'weekly_off' | 'holiday';
  expectedMinutes: number;
  workedMinutes: number;
  /** Where overtime rests on an approval: the minutes approved, beyond which nothing counts. */
  approvedMinutes?: number | undefined;
}

export interface OvertimeDay {
  date: string;
  expectedMinutes: number;
  workedMinutes: number;
  rawMinutes: number;
  countedMinutes: number;
}

export interface OvertimeResult {
  days: OvertimeDay[];
  rawMinutes: number;
  countedMinutes: number;
}

export function roundMinutes(minutes: number, step: number, mode: RoundingMode): number {
  if (!Number.isInteger(minutes) || minutes < 0)
    throw new RangeError('minutes must be a non-negative integer');
  if (step <= 1) return minutes;
  const whole = Math.floor(minutes / step);
  const rest = minutes - whole * step;
  if (rest === 0) return minutes;
  if (mode === 'down') return whole * step;
  if (mode === 'up') return (whole + 1) * step;
  return rest * 2 >= step ? (whole + 1) * step : whole * step;
}

export function computeOvertime(
  days: readonly OvertimeDayInput[],
  policy: Pick<OvertimePolicy, 'eligible' | 'minMinutes' | 'roundingMinutes' | 'roundingMode'>,
): OvertimeResult {
  const out: OvertimeDay[] = [];
  let raw = 0;
  let counted = 0;
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const over =
      day.dayType === 'working' && day.expectedMinutes > 0
        ? Math.max(0, day.workedMinutes - day.expectedMinutes)
        : 0;
    // The minimum is a test of the time worked over; only what counts stops at the approval, and
    // the record still shows all of it.
    const countable = Math.min(over, day.approvedMinutes ?? over);
    let count = 0;
    if (policy.eligible && countable > 0 && over >= policy.minMinutes) {
      count = Math.min(
        roundMinutes(countable, policy.roundingMinutes, policy.roundingMode),
        day.approvedMinutes ?? Number.MAX_SAFE_INTEGER,
      );
    }
    raw += over;
    counted += count;
    if (over > 0 || count > 0) {
      out.push({
        date: day.date,
        expectedMinutes: day.expectedMinutes,
        workedMinutes: day.workedMinutes,
        rawMinutes: over,
        countedMinutes: count,
      });
    }
  }
  return { days: out, rawMinutes: raw, countedMinutes: counted };
}

/**
 * Working days that have no shift: nothing is expected on them, so nothing can be counted as extra.
 * `noShift` is the attendance day's `no_roster` flag. A person with any such day is reported so the
 * screen can say why their overtime is empty.
 */
export function daysWithoutShift(
  days: readonly { date: string; dayType: string; noShift: boolean }[],
): string[] {
  return days
    .filter((d) => d.dayType === 'working' && d.noShift)
    .map((d) => d.date)
    .sort();
}

/** What a period with no overtime rows says: each case asks something different of the reader. */
export function emptyOvertimeReason(period: {
  computed: boolean;
  closed: boolean;
  canCompute: boolean;
}): 'computedNothing' | 'closedNotComputed' | 'notComputed' | 'notComputedOthers' {
  if (period.computed) return 'computedNothing';
  // A closed period offers no button, so it must not tell the reader to press one.
  if (period.closed) return 'closedNotComputed';
  return period.canCompute ? 'notComputed' : 'notComputedOthers';
}

// ---------------------------------------------------------------------------------------------
// The statutory limit (a flag only: it never changes what is counted)

export type LimitWindowKind = 'quarter' | 'year' | 'not_seeded';

/** The quarter or year that contains `date`, for a year that starts in `yearStartMonth` (1..12). */
export function limitWindow(
  date: string,
  kind: 'quarter' | 'year',
  yearStartMonth: number,
): { from: string; to: string } {
  const month = monthOf(date);
  const year = yearOf(date);
  const yearStartYear = month >= yearStartMonth ? year : year - 1;
  const monthsIntoYear = (month - yearStartMonth + 12) % 12;
  const spanMonths = kind === 'year' ? 12 : 3;
  const startOffset = kind === 'year' ? 0 : Math.floor(monthsIntoYear / 3) * 3;
  const startIndex = yearStartMonth - 1 + startOffset;
  const startY = yearStartYear + Math.floor(startIndex / 12);
  const startM = (startIndex % 12) + 1;
  const from = `${String(startY).padStart(4, '0')}-${String(startM).padStart(2, '0')}-01`;
  const endIndex = startIndex + spanMonths;
  const endY = yearStartYear + Math.floor(endIndex / 12);
  const endM = (endIndex % 12) + 1;
  const nextStart = `${String(endY).padStart(4, '0')}-${String(endM).padStart(2, '0')}-01`;
  return { from, to: addDays(nextStart, -1) };
}

export interface LimitFlag {
  limitMinutes: number | null;
  window: LimitWindowKind | null;
  windowFrom: string | null;
  windowTo: string | null;
  usedMinutes: number;
  over: boolean;
}

/** Where the person stands against the statutory overtime limit in the window. No limit seeded: never over. */
export function flagOvertimeLimit(input: {
  limitMinutes: number | null;
  window: LimitWindowKind | null;
  windowFrom: string | null;
  windowTo: string | null;
  usedMinutes: number;
}): LimitFlag {
  const limited =
    input.limitMinutes !== null && input.window !== null && input.window !== 'not_seeded';
  return {
    ...input,
    over: limited ? input.usedMinutes > (input.limitMinutes as number) : false,
  };
}

export { eachDate };

/**
 * Whether a person's month gets an overtime row. As before for everyone: where there is time over, or
 * a row already. A statutory count alone makes one only where the company has made it bind pay.
 */
export function needsOvertimeRow(input: {
  rawMinutes: number;
  statutory: { minutes: number; statutoryFloor: boolean; statutoryHours: boolean } | null;
  exempt: boolean;
  hasRow: boolean;
}): boolean {
  if (input.hasRow) return true;
  if (input.exempt) return false;
  const s = input.statutory;
  return (
    input.rawMinutes > 0 || Boolean(s && s.minutes > 0 && (s.statutoryFloor || s.statutoryHours))
  );
}

/**
 * Where a month's row stands after being worked out again with new figures. A rejection is reversed
 * only by a person: a rejected month with something to pay goes back to be decided, and one with
 * nothing left stays rejected; neither becomes approved by itself.
 */
export function recomputedStatus(input: {
  wasRejected: boolean;
  requiresApproval: boolean;
  countedMinutes: number;
  /** The statutory overtime where the company has made it bind pay; 0 otherwise. */
  bindingStatutoryMinutes: number;
}): 'pending' | 'approved' | 'rejected' {
  if (input.wasRejected)
    return input.countedMinutes > 0 || input.bindingStatutoryMinutes > 0 ? 'pending' : 'rejected';
  return input.requiresApproval ? 'pending' : 'approved';
}
