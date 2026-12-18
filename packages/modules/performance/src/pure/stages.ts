import type { CycleStage } from '../constants';

/*
 * Where a cycle stands by date. A cycle's stages follow each other: self, peers, manager,
 * calibration, release. Dates are the organisation's days (YYYY-MM-DD), compared as text.
 */
export interface CycleDates {
  goalLockDate: string;
  selfDueOn: string;
  peerDueOn: string;
  managerDueOn: string;
  calibrationDueOn: string;
  plannedReleaseOn: string;
  reminderDays: number;
}

/** The stage that is current on a date: the first whose due date has not passed. */
export function currentStage(dates: CycleDates, today: string): CycleStage {
  if (today <= dates.selfDueOn) return 'self';
  if (today <= dates.peerDueOn) return 'peer';
  if (today <= dates.managerDueOn) return 'manager';
  if (today <= dates.calibrationDueOn) return 'calibration';
  return 'release';
}

export function dueOf(dates: CycleDates, stage: CycleStage): string {
  switch (stage) {
    case 'self':
      return dates.selfDueOn;
    case 'peer':
      return dates.peerDueOn;
    case 'manager':
      return dates.managerDueOn;
    case 'calibration':
      return dates.calibrationDueOn;
    case 'release':
      return dates.plannedReleaseOn;
  }
}

/** From the lock date on, a goal of the cycle changes only with the manager's agreement. */
export function isGoalLocked(goalLockDate: string | null | undefined, today: string): boolean {
  return Boolean(goalLockDate) && today >= (goalLockDate as string);
}

/** Adds days to a YYYY-MM-DD date (calendar arithmetic in UTC, no time zone involved). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface ReminderDue {
  stage: CycleStage;
  dueOn: string;
  /** The key a sent reminder is recorded under: the stage and the day it went out. */
  key: string;
  overdue: boolean;
}

/**
 * The reminders to send on `today` for stages of an open cycle: one on the day that is
 * `reminderDays` before a due date, one on the due date itself, one the day after it (overdue).
 * The sweep records each key, so running it again the same day sends nothing twice.
 */
export function remindersDue(
  dates: CycleDates,
  today: string,
  stages: readonly CycleStage[] = ['self', 'peer', 'manager', 'calibration'],
): ReminderDue[] {
  const out: ReminderDue[] = [];
  for (const stage of stages) {
    const dueOn = dueOf(dates, stage);
    const before = addDays(dueOn, -dates.reminderDays);
    const after = addDays(dueOn, 1);
    if (today === before || today === dueOn || today === after) {
      out.push({ stage, dueOn, key: `${stage}:${today}`, overdue: today === after });
    }
  }
  return out;
}
