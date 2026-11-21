import { orgs, type Database } from '@solarhr/db';
import { businessDate, systemActor, withScope } from '@solarhr/core';
import { orgTimeZone } from '@solarhr/module-attendance';
import { runAccrual } from './accrual';
import { runCompOffExpiry, syncCompOffCredits } from './compoff';
import { addDays } from './pure';

/*
 * Jobs the worker runs. They take the time as an argument (a late or repeated run is harmless: the
 * ledger's idempotency keys make a second run add nothing) and work one organisation at a time, so a
 * failure stays local; they report counts, never names.
 */

export interface LeaveJobResult {
  orgs: number;
  credited: number;
  expired: number;
  noticesSent: number;
  errors: number;
}

/** Credits accrual for periods that started in the last `lookbackDays` days. */
export async function runAccrualJob(
  db: Database,
  options: { now: Date; lookbackDays?: number },
): Promise<LeaveJobResult> {
  const result: LeaveJobResult = { orgs: 0, credited: 0, expired: 0, noticesSent: 0, errors: 0 };
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    result.orgs += 1;
    try {
      const summary = await withScope(db, systemActor(org.id), async (s) => {
        const today = businessDate(await orgTimeZone(s), options.now);
        return runAccrual(
          s,
          { from: addDays(today, -(options.lookbackDays ?? 92)), to: today },
          { now: options.now },
        );
      });
      result.credited += summary.credited;
    } catch {
      result.errors += 1;
    }
  }
  return result;
}

/** Credits approved holiday-work claims as compensatory days off, then warns about and expires unused ones. */
export async function runCompOffJob(
  db: Database,
  options: { now: Date; lookbackDays?: number },
): Promise<LeaveJobResult> {
  const result: LeaveJobResult = { orgs: 0, credited: 0, expired: 0, noticesSent: 0, errors: 0 };
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    result.orgs += 1;
    try {
      await withScope(db, systemActor(org.id), async (s) => {
        const today = businessDate(await orgTimeZone(s), options.now);
        const synced = await syncCompOffCredits(
          s,
          { from: addDays(today, -(options.lookbackDays ?? 120)), to: today },
          { now: options.now },
        );
        const expiry = await runCompOffExpiry(s, { now: options.now });
        result.credited += synced.credited;
        result.expired += expiry.expired;
        result.noticesSent += expiry.noticesSent;
      });
    } catch {
      result.errors += 1;
    }
  }
  return result;
}
