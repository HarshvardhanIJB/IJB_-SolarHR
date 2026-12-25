import { and, asc, eq, gte, isNotNull, isNull, lte, or } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  attendancePunches,
  employments,
  orgs,
  type Database,
} from '@solarhr/db';
import {
  ConflictError,
  businessDate,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { addDays, shiftSpan } from './engine';
import { AUDIT } from './constants';
import { settleLateLossOfPay } from './late-review';
import { orgTimeZone, recomputeDays } from './compute';
import { dayContext } from './person';
import { assertPeriodOpen } from './seams';

/*
 * Jobs the worker runs. Both take the time as an argument (a late or repeated run is harmless) and
 * work one organisation and one person-day at a time, so a failure stays local and the job reports
 * counts, never names.
 */

/**
 * Records the loss of pay of late-arrival deductions whose leave part has been approved since they
 * were confirmed, one organisation at a time. Idempotent: each decision has its own reference.
 */
export async function runLateSettleSweep(
  db: Database,
): Promise<{ recorded: number; errors: number }> {
  const result = { recorded: 0, errors: 0 };
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    try {
      const settled = await withScope(db, systemActor(org.id), settleLateLossOfPay);
      result.recorded += settled.recorded;
      result.errors += settled.refused;
    } catch {
      result.errors += 1;
    }
  }
  return result;
}

export interface AutoCheckoutResult {
  closed: number;
  skipped: number;
  errors: number;
}

/**
 * Adds the check-out for days with a check-in and no check-out once the policy's automatic
 * check-out time has passed. The punch is made by the system at the shift end (or at the check-in
 * when that came later), and the day is recomputed. Idempotent: the punch key is fixed per day.
 */
export async function runAutoCheckoutSweep(
  db: Database,
  options: { now: Date },
): Promise<AutoCheckoutResult> {
  const result: AutoCheckoutResult = { closed: 0, skipped: 0, errors: 0 };
  const orgRows = await db.select({ id: orgs.id }).from(orgs);
  for (const org of orgRows) {
    const due = await db
      .select({
        id: attendanceDailyRecords.id,
        personId: attendanceDailyRecords.personId,
        workDate: attendanceDailyRecords.workDate,
      })
      .from(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.orgId, org.id),
          isNotNull(attendanceDailyRecords.autoCheckoutAt),
          lte(attendanceDailyRecords.autoCheckoutAt, options.now),
        ),
      )
      .orderBy(asc(attendanceDailyRecords.autoCheckoutAt))
      .limit(500);
    for (const record of due) {
      try {
        const closed = await withScope(db, systemActor(org.id), (s) =>
          closeDay(s, record.personId, record.workDate, options.now),
        );
        if (closed) result.closed += 1;
        else result.skipped += 1;
      } catch (error) {
        if (error instanceof ConflictError) result.skipped += 1;
        else result.errors += 1;
      }
    }
  }
  return result;
}

async function closeDay(
  s: ScopedSession,
  personId: string,
  date: string,
  now: Date,
): Promise<boolean> {
  await assertPeriodOpen(s, { personId, date });
  const day = await dayContext(s, personId, date);
  if (!day.roster.shift) return false;
  const rows = await s.tx
    .select()
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        eq(attendancePunches.personId, personId),
        gte(attendancePunches.punchedAt, new Date(day.window.from)),
        lte(attendancePunches.punchedAt, new Date(day.window.to)),
      ),
    )
    .orderBy(asc(attendancePunches.punchedAt), asc(attendancePunches.id));
  const last = rows.at(-1);
  if (!last || last.direction !== 'in') return false;
  const span = shiftSpan(date, day.roster.shift, day.timeZone);
  const outAt = new Date(Math.max(span.endMs, last.punchedAt.getTime()));
  const [inserted] = await s.tx
    .insert(attendancePunches)
    .values({
      orgId: s.actor.orgId,
      personId,
      punchedAt: outAt,
      direction: 'out',
      kind: last.kind,
      source: 'system',
      idempotencyKey: `auto:${personId}:${date}`,
      createdBy: null,
    })
    .onConflictDoNothing()
    .returning({ id: attendancePunches.id });
  if (inserted) {
    await s.audit({
      action: 'attendance.punch.auto',
      entityType: AUDIT.punch,
      entityId: inserted.id,
      after: { direction: 'out', source: 'system' },
      metadata: { workDate: date, personId },
    });
  }
  await recomputeDays(s, { personIds: [personId], from: date, to: date, now });
  return inserted !== undefined;
}

export interface NightlyResult {
  people: number;
  written: number;
  skipped: number;
  errors: number;
}

/**
 * Brings every employee's recent days up to date: finishes yesterday (absent, weekly off, holiday,
 * leave), picks up rule, roster, holiday or leave changes (the inputs hash decides what rewrites),
 * and raises holiday-work claims. `days` is how many days back to look (default 3).
 */
export async function runNightlyRecompute(
  db: Database,
  options: { now: Date; days?: number },
): Promise<NightlyResult> {
  const result: NightlyResult = { people: 0, written: 0, skipped: 0, errors: 0 };
  const orgRows = await db.select({ id: orgs.id }).from(orgs);
  for (const org of orgRows) {
    try {
      const outcome = await withScope(db, systemActor(org.id), async (s) => {
        const today = businessDate(await orgTimeZone(s), options.now);
        const from = addDays(today, -((options.days ?? 3) - 1));
        const rows = await s.tx
          .selectDistinct({ id: employments.personId })
          .from(employments)
          .where(
            and(
              eq(employments.orgId, org.id),
              lte(employments.startDate, today),
              or(isNull(employments.endDate), gte(employments.endDate, from)),
            ),
          );
        return { ids: rows.map((r) => r.id), from, today };
      });
      result.people += outcome.ids.length;
      for (let i = 0; i < outcome.ids.length; i += 50) {
        const chunk = outcome.ids.slice(i, i + 50);
        try {
          const summary = await withScope(db, systemActor(org.id), (s) =>
            recomputeDays(s, {
              personIds: chunk,
              from: outcome.from,
              to: outcome.today,
              now: options.now,
            }),
          );
          result.written += summary.written;
          result.skipped += summary.skipped;
        } catch {
          result.errors += 1;
        }
      }
    } catch {
      result.errors += 1;
    }
  }
  return result;
}
