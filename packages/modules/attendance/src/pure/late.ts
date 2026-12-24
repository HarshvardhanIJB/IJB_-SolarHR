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

export type NotCountedReason = 'regularised' | 'half_day_leave' | 'half_day';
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
  milliDays: number;
}

export interface LateResult {
  arrivals: LateArrival[];
  due: LateDeductionDue[];
}

export function evaluateLateness(days: readonly LateDay[], rule: LateRule): LateResult {
  const arrivals: LateArrival[] = [];
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const events: { kind: LateArrival['kind']; minutes: number; halfDay: string }[] = [];
    if (day.flags.includes('late'))
      events.push({ kind: 'late', minutes: day.lateMinutes, halfDay: 'half_day_late' });
    if (rule.includeEarlyExit && day.flags.includes('early_leaving'))
      events.push({ kind: 'early', minutes: day.earlyMinutes, halfDay: 'half_day_early' });
    for (const event of events) {
      // A corrected day does not count; a day on half-day leave, or already a half day for this
      // very lateness, is not charged twice.
      const reason: NotCountedReason | null = day.flags.includes('regularised')
        ? 'regularised'
        : day.flags.includes('half_day_leave')
          ? 'half_day_leave'
          : day.flags.includes(event.halfDay)
            ? 'half_day'
            : null;
      arrivals.push({
        date: day.date,
        kind: event.kind,
        minutes: event.minutes,
        state: reason ? 'not_counted' : 'within_allowance',
        reason,
        deduction: null,
      });
    }
  }
  const due: LateDeductionDue[] = [];
  if (rule.every <= 0) return { arrivals, due };
  const countable = arrivals.filter((a) => a.state !== 'not_counted');
  const exceeded = countable.length > rule.allowance;
  const counted =
    rule.counting === 'after_allowance'
      ? countable.slice(rule.allowance)
      : exceeded
        ? countable
        : [];
  for (const a of counted) a.state = 'counted';
  for (let end = rule.every; end <= counted.length; end += rule.every) {
    const group = counted.slice(end - rule.every, end);
    // Counting from the first arrival, a group only becomes due once the allowance is passed.
    const trigger =
      rule.counting === 'all_once_exceeded'
        ? countable[Math.max(end - 1, rule.allowance)]!
        : group[group.length - 1]!;
    const ordinal = end / rule.every;
    trigger.state = 'triggered';
    trigger.deduction = ordinal;
    due.push({
      ordinal,
      date: trigger.date,
      arrivalDates: group.map((a) => a.date),
      milliDays: rule.deductionMilli,
    });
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
