import { daysBetween } from './dates';

export interface Reminder {
  /** The one to send now. */
  send: number;
  /** Every threshold reached: they are all claimed, so a job that missed days sends one, not many. */
  claim: number[];
}

/** After the last day a certificate is valid: told once. */
export const EXPIRED_THRESHOLD = -1;

export function certificateReminder(
  expiresOn: string,
  today: string,
  days: readonly number[],
): Reminder | null {
  const left = daysBetween(today, expiresOn);
  const reached = [...new Set([...days.filter((d) => d >= 0), EXPIRED_THRESHOLD])].filter(
    (threshold) => left <= threshold,
  );
  return reached.length === 0 ? null : { send: Math.min(...reached), claim: reached };
}

/** Once when an assignment comes close, then once for every `repeatDays` it stays overdue. */
export function assignmentReminder(
  dueOn: string,
  today: string,
  dueSoonDays: number,
  repeatDays: number,
): Reminder | null {
  const left = daysBetween(today, dueOn);
  if (left > dueSoonDays) return null;
  if (left >= 0) return { send: dueSoonDays, claim: [dueSoonDays] };
  const period = Math.floor((-left - 1) / Math.max(1, repeatDays));
  const threshold = -(1 + period * Math.max(1, repeatDays));
  return { send: threshold, claim: [threshold] };
}
