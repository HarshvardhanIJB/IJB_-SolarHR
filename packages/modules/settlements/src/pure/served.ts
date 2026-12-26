/*
 * Notice served by a person who resigns while absent without notice: only days attended or on
 * approved leave inside the notice period count. A day off or a holiday counts when the working day
 * before it counted (or, at the start of the period, the one after), so a full week worked is not
 * short by its Sunday. A day still to come counts until it has passed. Pure; dates as ISO text.
 */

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
}

const WORKED: readonly string[] = ['present', 'half_day', 'on_duty', 'on_leave'];
const OFF: readonly string[] = ['weekly_off', 'holiday'];

const next = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export function noticeDaysServed(input: {
  from: string;
  to: string;
  today: string;
  days: readonly ServedDay[];
  leave: readonly { from: string; to: string }[];
}): NoticeServed {
  const status = new Map(input.days.map((d) => [d.date, d.status]));
  const onLeave = (date: string) => input.leave.some((l) => l.from <= date && l.to >= date);
  const worked = (date: string) => onLeave(date) || WORKED.includes(status.get(date) ?? '');
  let served = 0;
  let absent = 0;
  let toCome = 0;
  let before: boolean | null = null;
  for (let date = input.from; date <= input.to; date = next(date)) {
    if (date >= input.today) {
      toCome += 1;
      served += 1;
      continue;
    }
    if (OFF.includes(status.get(date) ?? '') && !onLeave(date)) {
      let counts = before;
      if (counts === null) {
        let after = next(date);
        while (after <= input.to && OFF.includes(status.get(after) ?? '')) after = next(after);
        counts = after <= input.to && (after >= input.today || worked(after));
      }
      if (counts) served += 1;
      else absent += 1;
      continue;
    }
    before = worked(date);
    if (before) served += 1;
    else absent += 1;
  }
  return { served, absent, toCome };
}
