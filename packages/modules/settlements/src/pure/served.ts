/*
 * Notice served by a person who resigns while absent without notice: only days attended or on
 * approved leave inside the notice period count. A day off or a holiday counts when the working day
 * before it counted (or, at the start of the period, the one after), so a full week worked is not
 * short by its Sunday. A day still to come counts until it has passed. A working day that has passed
 * with no record is unknown: neither served nor absent, and nothing may be decided on it. Pure;
 * dates as ISO text.
 */

import { isAttended } from '@solarhr/module-attendance/client';

export interface ServedDay {
  date: string;
  status: string;
}

export interface NoticeServed {
  /** Days counted as served, the days still to come among them. */
  served: number;
  /** Days of the period that have passed without the person attending or on leave. */
  absent: number;
  toCome: number;
  /** Passed working days of the period that have no record. */
  unknown: string[];
}

const OFF: readonly string[] = ['weekly_off', 'holiday'];

const next = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export function noticeDaysServed(input: {
  from: string;
  to: string;
  today: string;
  days: readonly ServedDay[];
  leave: readonly { from: string; to: string }[];
  /** Weekly offs and holidays of the calendar, for the dates with no record. */
  off?: readonly string[];
}): NoticeServed {
  const status = new Map(input.days.map((d) => [d.date, d.status]));
  const calendar = new Set(input.off ?? []);
  const onLeave = (date: string) => input.leave.some((l) => l.from <= date && l.to >= date);
  const isOff = (date: string) => {
    const recorded = status.get(date);
    return recorded === undefined ? calendar.has(date) : OFF.includes(recorded);
  };
  /** Null when nothing says whether they came. */
  const worked = (date: string): boolean | null => {
    if (onLeave(date)) return true;
    const recorded = status.get(date);
    // Attendance's own word for having come, and approved leave as it records it.
    return recorded === undefined ? null : isAttended(recorded) || recorded === 'on_leave';
  };
  let served = 0;
  let absent = 0;
  let toCome = 0;
  const unknown: string[] = [];
  // Whether the last working day counted: undefined before the first one.
  let before: boolean | null | undefined;
  for (let date = input.from; date <= input.to; date = next(date)) {
    if (date >= input.today) {
      toCome += 1;
      served += 1;
      continue;
    }
    if (isOff(date) && !onLeave(date)) {
      let counts = before;
      if (counts === undefined) {
        let after = next(date);
        while (after <= input.to && isOff(after)) after = next(after);
        counts = after > input.to ? false : after >= input.today ? true : worked(after);
      }
      // Beside a day nothing is known of, the day off is not decided either.
      if (counts === true) served += 1;
      else if (counts === false) absent += 1;
      continue;
    }
    before = worked(date);
    if (before === null) unknown.push(date);
    else if (before) served += 1;
    else absent += 1;
  }
  return { served, absent, toCome, unknown };
}
