import { businessDate } from '@solarhr/core';

/*
 * When a backup or a restore test is due, decided from stored times and the organisation's own clock,
 * never from a job that fires at a fixed hour. A worker that sleeps through the night (a host that
 * stops idle services) wakes, looks, and runs what is overdue. Pure: the time and the facts are arguments.
 */

const HOUR = 3_600_000;
export const RETRY_AFTER_MS = 60 * 60 * 1000;
/** A backup or restore test older than this is overdue whatever the time of day. */
export const OVERDUE_AFTER_MS = 24 * HOUR;

/** The organisation's calendar day and time of day (HH:MM) at an instant. */
export function localClock(timezone: string, at: Date): { date: string; hm: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return { date: businessDate(timezone, at), hm: `${get('hour')}:${get('minute')}` };
}

export interface TickFacts {
  now: Date;
  timezone: string;
  backupAt: string;
  restoreTestAt: string;
  /** The newest backup run of any outcome (a failed night is retried after an hour, not every minute). */
  lastBackupStartedAt: Date | null;
  lastGoodBackupAt: Date | null;
  lastRestoreStartedAt: Date | null;
}

export function backupIsDue(f: TickFacts): boolean {
  if (f.lastBackupStartedAt && f.now.getTime() - f.lastBackupStartedAt.getTime() < RETRY_AFTER_MS) {
    return false;
  }
  if (!f.lastGoodBackupAt) return true;
  if (f.now.getTime() - f.lastGoodBackupAt.getTime() >= OVERDUE_AFTER_MS) return true;
  const clock = localClock(f.timezone, f.now);
  return clock.hm >= f.backupAt && localClock(f.timezone, f.lastGoodBackupAt).date < clock.date;
}

export function restoreTestIsDue(f: TickFacts): boolean {
  if (!f.lastGoodBackupAt) return false;
  if (
    f.lastRestoreStartedAt &&
    f.now.getTime() - f.lastRestoreStartedAt.getTime() < RETRY_AFTER_MS
  ) {
    return false;
  }
  if (!f.lastRestoreStartedAt) return true;
  if (f.now.getTime() - f.lastRestoreStartedAt.getTime() >= OVERDUE_AFTER_MS) return true;
  const clock = localClock(f.timezone, f.now);
  return (
    clock.hm >= f.restoreTestAt && localClock(f.timezone, f.lastRestoreStartedAt).date < clock.date
  );
}
