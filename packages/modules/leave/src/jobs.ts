import { sql } from '@solarhr/db/orm';
import { orgs, type Database } from '@solarhr/db';
import { businessDate, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { orgTimeZone } from '@solarhr/module-attendance';
import { runAccrual } from './accrual';
import { remindOverdueCompOff, runCompOffExpiry, syncCompOffCredits } from './compoff';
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

/**
 * A company going live brings its people in before its leave balances. Until its leave step in the
 * go-live checklist is committed (opening balances brought over, or "no opening balances" declared,
 * each approved by a second person), nightly accrual does not run for it: it would credit the imported
 * people on the first night, and an opening balance is refused where the ledger already holds entries.
 * A site that never used the checklist (the demo, a site that has been running) has no committed
 * organisation import and is not held.
 */
export async function accrualHeldForGoLive(
  s: Pick<ScopedSession, 'tx' | 'actor'>,
): Promise<boolean> {
  const rows = await s.tx.execute<{ held: boolean }>(sql`
    select (
      exists (select 1 from org_import_batches where org_id = ${s.actor.orgId}::uuid and status = 'committed')
      and not exists (
        select 1 from go_live_batches
         where org_id = ${s.actor.orgId}::uuid and step = 'leave' and status = 'committed')
    ) as held`);
  return rows.rows[0]?.held === true;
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
        if (await accrualHeldForGoLive(s)) return { credited: 0 };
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
        result.noticesSent += await remindOverdueCompOff(s, { now: options.now });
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
