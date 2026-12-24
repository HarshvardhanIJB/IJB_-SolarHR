import { daysBetween } from './dates';

export type AssignmentState = 'assigned' | 'due' | 'done' | 'overdue' | 'cancelled';

export interface AssignmentDates {
  dueOn: string;
  completedOn: string | null;
  cancelledOn: string | null;
}

/** An assignment's state on a date. Nothing is stored: a day passing is enough to change it. */
export function assignmentState(
  a: AssignmentDates,
  today: string,
  dueSoonDays: number,
): AssignmentState {
  if (a.completedOn) return 'done';
  if (a.cancelledOn) return 'cancelled';
  if (a.dueOn < today) return 'overdue';
  return daysBetween(today, a.dueOn) <= dueSoonDays ? 'due' : 'assigned';
}

export type CertificateState = 'valid' | 'expiring' | 'expired';

/** A certificate is valid up to and including its expiry date. */
export function certificateState(
  expiresOn: string | null,
  today: string,
  warnDays: number,
): CertificateState {
  if (!expiresOn) return 'valid';
  if (expiresOn < today) return 'expired';
  return daysBetween(today, expiresOn) <= warnDays ? 'expiring' : 'valid';
}
