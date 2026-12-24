/*
 * The late-arrival rule: which arrivals of a month were within the allowance, which count, and
 * which of them cost part of a day. Pure: the rule is data (the late policy pack), the days are the
 * stored daily records. Nothing is deducted here; a person confirms each deduction.
 */

export const LATE_COUNTING = ['after_allowance', 'all_once_exceeded'] as const;
/**
 * `after_allowance`: the first N arrivals are free; only those after them are counted in groups.
 * `all_once_exceeded`: within the allowance nothing is counted; once it is passed, every arrival of
 * the month counts, the first N too.
 */
export type LateCounting = (typeof LATE_COUNTING)[number];

export const LATE_MONTHS = ['calendar', 'cycle'] as const;
export type LateMonth = (typeof LATE_MONTHS)[number];

export interface LateRule {
  /** Every this many counted arrivals cost `deductionMilli`; 0 switches the rule off. */
  every: number;
  allowance: number;
  counting: LateCounting;
  includeEarlyExit: boolean;
  /** Thousandths of a day. */
  deductionMilli: number;
  /** Leave type code the day is taken from first; null: loss of pay at once. */
  leaveTypeCode: string | null;
  /** Whether "a month" is the calendar month or the attendance cycle. */
  month: LateMonth;
}

export interface LateDay {
  date: string;
  flags: readonly string[];
  lateMinutes: number;
  earlyMinutes: number;
}

export type NotCountedReason =
  'regularised' | 'half_day_leave' | 'half_day' | 'no_rule' | 'already_deducted';
export type ArrivalState = 'within_allowance' | 'counted' | 'triggered' | 'not_counted';

export interface LateArrival {
  date: string;
  kind: 'late' | 'early';
  minutes: number;
  state: ArrivalState;
  reason: NotCountedReason | null;
  /** The deduction this arrival triggered (1, 2, ...). */
  deduction: number | null;
}

export interface LateDeductionDue {
  /** 1 for the first deduction of the month. */
  ordinal: number;
  /** The arrival that made it due. */
  date: string;
  /** The arrivals that make up this group. */
  arrivalDates: string[];
  /** The arrivals that were inside the allowance when it fell due. */
  allowanceDates: string[];
  milliDays: number;
  /** The leave type the rule in force on `date` names. */
  leaveTypeCode: string | null;
}

export interface LateResult {
  arrivals: LateArrival[];
  due: LateDeductionDue[];
}

/**
 * Each arrival is judged by the rule in force on its own date: whether it counts, whether it is
 * inside the allowance, and, for the arrival that completes a group, how many make a group and what
 * the group costs. So a rule changed inside a month applies from the day it takes effect.
 *
 * `spent` lists the dates of arrivals a decision already holds, once for each arrival held. A spent
 * arrival joins no new group and takes no place in the allowance, so it is never charged again;
 * where everything counts once the allowance is passed, it still counts towards passing it.
 */
export function evaluateLateness(
  days: readonly LateDay[],
  rule: LateRule | ((date: string) => LateRule | null),
  spent: readonly string[] = [],
): LateResult {
  const unclaimed = new Map<string, number>();
  for (const date of spent) unclaimed.set(date, (unclaimed.get(date) ?? 0) + 1);
  const ruleOn = typeof rule === 'function' ? rule : () => rule;
  const arrivals: LateArrival[] = [];
  const due: LateDeductionDue[] = [];
  /** Inside the allowance so far, and counted but not yet part of a group. */
  const held: LateArrival[] = [];
  const counted: LateArrival[] = [];
  let running = 0;
  /** Turns the counted arrivals into groups; `by` is the arrival that made them due. */
  const group = (current: LateRule, by: LateArrival, mark: boolean) => {
    while (counted.length >= current.every) {
      const members = counted.splice(0, current.every);
      if (mark) {
        by.state = 'triggered';
        by.deduction = due.length + 1;
      }
      due.push({
        ordinal: due.length + 1,
        date: by.date,
        arrivalDates: members.map((a) => a.date),
        allowanceDates: held.map((a) => a.date),
        milliDays: current.deductionMilli,
        leaveTypeCode: current.leaveTypeCode,
      });
    }
  };
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const current = ruleOn(day.date);
    const events: { kind: LateArrival['kind']; minutes: number; halfDay: string }[] = [];
    if (day.flags.includes('late'))
      events.push({ kind: 'late', minutes: day.lateMinutes, halfDay: 'half_day_late' });
    if (current?.includeEarlyExit && day.flags.includes('early_leaving'))
      events.push({ kind: 'early', minutes: day.earlyMinutes, halfDay: 'half_day_early' });
    for (const event of events) {
      // A corrected day does not count; a day on half-day leave, or already a half day for this
      // very lateness, is not charged twice.
      const own: NotCountedReason | null = day.flags.includes('regularised')
        ? 'regularised'
        : day.flags.includes('half_day_leave')
          ? 'half_day_leave'
          : day.flags.includes(event.halfDay)
            ? 'half_day'
            : !current || current.every <= 0
              ? 'no_rule'
              : null;
      const left = unclaimed.get(day.date) ?? 0;
      if (left > 0) unclaimed.set(day.date, left - 1);
      const reason: NotCountedReason | null = left > 0 ? 'already_deducted' : own;
      const arrival: LateArrival = {
        date: day.date,
        kind: event.kind,
        minutes: event.minutes,
        state: reason ? 'not_counted' : 'within_allowance',
        reason,
        deduction: null,
      };
      arrivals.push(arrival);
      const passes = !reason || (!own && current?.counting === 'all_once_exceeded');
      if (!passes || !current) continue;
      running += 1;
      if (running <= current.allowance) {
        if (!reason) held.push(arrival);
        continue;
      }
      // Counting from the first arrival, those held so far join once the allowance is passed.
      if (current.counting === 'all_once_exceeded') counted.push(...held.splice(0));
      if (!reason) counted.push(arrival);
      for (const c of counted) if (c.state !== 'triggered') c.state = 'counted';
      group(current, arrival, !reason);
    }
  }
  return { arrivals, due };
}

/** Splits a deduction between the leave balance and loss of pay: leave first, as far as it goes. */
export function splitDeduction(
  milliDays: number,
  availableLeaveMilli: number,
): { leaveMilli: number; lopMilli: number } {
  const leaveMilli = Math.max(0, Math.min(milliDays, availableLeaveMilli));
  return { leaveMilli, lopMilli: milliDays - leaveMilli };
}
