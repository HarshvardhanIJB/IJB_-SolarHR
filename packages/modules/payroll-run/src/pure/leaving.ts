/*
 * A close record made before a person's exit was recorded counts them as employed to the end of its
 * period, with loss of pay for the days after their last one. Pay is prorated to the last working
 * day, which already leaves those days out: their loss of pay, taken off as well, would wipe out
 * the days worked. One rule for the run, the settlement's preview and what an absence is owed.
 */

/** The day counts of a close record this changes, in thousandths of a day. */
export interface RecordedDays {
  daysEmployed: number;
  workingDaysEmployed: number;
  lop: number;
  paidDays: number;
}

/** A dated loss of pay, or a correction of one, by the day it is for. */
export interface DatedLoss {
  id: string;
  date: string;
  milliDays: number;
}

/**
 * The loss of pay a record holds for days after the last working day. Only corrections netted into
 * the record count: one made after the close was never in its total, and taking it out again would
 * cost the person that day.
 */
export function lossAfter(
  lastDay: string,
  recordedTo: string,
  losses: readonly DatedLoss[],
  corrections: readonly DatedLoss[],
  netted: ReadonlySet<string>,
): number {
  const later = (x: DatedLoss) => x.date > lastDay && x.date <= recordedTo;
  const sum = (list: readonly DatedLoss[]) =>
    list.filter(later).reduce((total, x) => total + x.milliDays, 0);
  return Math.max(0, sum(losses) - sum(corrections.filter((x) => netted.has(x.id))));
}

/** The record's day counts as they stand for someone whose last working day fell inside it. */
export function endedOnLastDay<T extends RecordedDays>(
  days: T,
  after: { daysMilli: number; lossMilli: number },
): T {
  const loss = Math.min(after.lossMilli, days.lop);
  const daysEmployed = Math.max(0, days.daysEmployed - after.daysMilli);
  const lop = days.lop - loss;
  return {
    ...days,
    daysEmployed,
    workingDaysEmployed: Math.max(0, days.workingDaysEmployed - loss),
    lop,
    paidDays: Math.max(0, daysEmployed - lop),
  };
}

/**
 * Marks, in what a run or a preview hashes of a person, that the rule above can apply to them: their
 * job ends before the attendance period does. Figures worked out before the rule existed carry no
 * mark, so they no longer match and are worked out again; nobody else's change.
 */
export function endedMark(
  lastDay: string | null,
  recordedTo: string | null | undefined,
): { ended?: true } {
  return lastDay && recordedTo && lastDay < recordedTo ? { ended: true } : {};
}
