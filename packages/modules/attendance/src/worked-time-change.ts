import { and, desc, eq, inArray, or, sql } from '@solarhr/db/orm';
import { attendanceDailyRecords, attendancePunches, auditLog, type Database } from '@solarhr/db';
import { systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { recomputeDays } from './compute';
import { AUDIT } from './constants';
import { statusRank } from './device-effect';
import { closedDays, dayKey, hasClosedDaysProvider } from './device-seams';
import { peopleInScope, personLabels, type PersonLabel } from './devices';
import { attendancePermissions as p } from './permissions';

/*
 * Since WP-63a the automatic check-out no longer replaces a check-out the person made
 * (engine/day.ts). A day stored before that keeps the automatic time until something else makes it
 * be worked out again, and nothing would say why it moved. This does it deliberately, at a
 * release: the open days where an automatic check-out follows one of the person's own are worked
 * out again, and each change of worked time is audited with the reason. A closed day is never
 * touched. Run it where the period lock is registered.
 */

/** The reason as HR reads it in the audit trail. */
export const AUTOMATIC_CHECKOUT_REASON =
  'The real check-out now stands in place of the automatic one';
const ACTION = 'attendance.day.recomputed';
const SKIPPED_ACTION = 'attendance.day.recompute_skipped';

/**
 * The most days one release works out again, so one organisation cannot hold the release (and its
 * period locks) for hours. The newest come first; the rest are listed for HR, not silently left.
 */
export const RELEASE_DAYS_LIMIT = 2_000;

export interface WorkedTimeChange {
  /** Open days still showing an automatic check-out although the person checked out. */
  affected: number;
  /** Of those, the days whose worked time or check-out moved. */
  changed: number;
  /** Such days left as they are because their period is closed. */
  closed: number;
  /** Days whose status is now worse (present to half day, say): listed for HR. */
  worse: number;
  /** Days that could not be worked out (no policy or no seat): listed for HR with the worse. */
  skipped: number;
  /** Days over the limit, not tried: listed for HR too. */
  left: number;
}

type Stored = typeof attendanceDailyRecords.$inferSelect;

/**
 * The days that still show the automatic time although the person checked out before it, in one
 * query. A day already put right shows their own time, so a second run does not find it.
 */
const daysShowingAutomaticTime = async (s: ScopedSession): Promise<Stored[]> => {
  const rows = await s.tx
    .select({ record: attendanceDailyRecords })
    .from(attendancePunches)
    .innerJoin(
      attendanceDailyRecords,
      and(
        eq(attendanceDailyRecords.orgId, attendancePunches.orgId),
        eq(attendanceDailyRecords.personId, attendancePunches.personId),
        eq(attendanceDailyRecords.lastOutAt, attendancePunches.punchedAt),
      ),
    )
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        eq(attendancePunches.source, 'system'),
        sql`${attendancePunches.idempotencyKey} like 'auto:%:' || ${attendanceDailyRecords.workDate}::text`,
        sql`exists (
          select 1 from attendance_punches own
           where own.org_id = ${attendancePunches.orgId}
             and own.person_id = ${attendancePunches.personId}
             and own.direction = 'out' and own.source <> 'system'
             and own.punched_at < ${attendancePunches.punchedAt}
             and own.punched_at >= ${attendancePunches.punchedAt} - interval '1 day')`,
      ),
    )
    .orderBy(desc(attendanceDailyRecords.workDate), attendanceDailyRecords.personId);
  return rows.map((r) => r.record);
};

const figures = (row: Stored) => ({
  status: row.status,
  workedMinutes: row.workedMinutes,
  lastOutAt: row.lastOutAt?.toISOString() ?? null,
});

export async function applyAutomaticCheckoutRule(
  s: ScopedSession,
  options: { now?: Date; limit?: number } = {},
): Promise<WorkedTimeChange> {
  const found = await daysShowingAutomaticTime(s);
  const closed = await closedDays(
    s,
    found.map((r) => ({ personId: r.personId, date: r.workDate })),
  );
  const open = found.filter((r) => !closed.has(dayKey(r.personId, r.workDate)));
  const taken = open.slice(0, options.limit ?? RELEASE_DAYS_LIMIT);
  const result: WorkedTimeChange = {
    affected: open.length,
    changed: 0,
    closed: found.length - open.length,
    worse: 0,
    skipped: 0,
    left: open.length - taken.length,
  };
  /** Nothing tries it again by itself, and this step runs once: HR has to be told the day. */
  const tell = (before: Stored) =>
    s.audit({
      action: SKIPPED_ACTION,
      entityType: AUDIT.record,
      entityId: before.id,
      before: figures(before),
      metadata: { personId: before.personId, workDate: before.workDate },
    });
  for (const before of open.slice(taken.length)) await tell(before);

  const byDate = new Map<string, Stored[]>();
  for (const row of taken) {
    const day = byDate.get(row.workDate);
    if (day) day.push(row);
    else byDate.set(row.workDate, [row]);
  }
  for (const [date, rows] of byDate) {
    const ids = rows.map((r) => r.id);
    // The inputs are what they were, so the stored hash would call the record current.
    await s.tx
      .update(attendanceDailyRecords)
      .set({ inputHash: '' })
      .where(inArray(attendanceDailyRecords.id, ids));
    await recomputeDays(s, {
      personIds: rows.map((r) => r.personId),
      from: date,
      to: date,
      now: options.now ?? clockNow(),
    });
    const now = await s.tx
      .select()
      .from(attendanceDailyRecords)
      .where(inArray(attendanceDailyRecords.id, ids));
    const after = new Map(now.map((r) => [r.id, r]));
    for (const before of rows) {
      const done = after.get(before.id);
      // Still without a hash: the computation passed this one by.
      if (!done || done.inputHash === '') {
        result.skipped += 1;
        await tell(before);
        continue;
      }
      if (
        done.workedMinutes === before.workedMinutes &&
        done.lastOutAt?.getTime() === before.lastOutAt?.getTime()
      )
        continue;
      result.changed += 1;
      const worse = statusRank(done.status) < statusRank(before.status);
      if (worse) result.worse += 1;
      await s.audit({
        action: ACTION,
        entityType: AUDIT.record,
        entityId: before.id,
        before: figures(before),
        after: figures(done),
        metadata: {
          reason: AUTOMATIC_CHECKOUT_REASON,
          personId: before.personId,
          workDate: before.workDate,
          worse,
        },
      });
    }
  }
  return result;
}

/**
 * The release step: once per organisation, called where closed periods are known. It stops the
 * release rather than guess whether a day is closed.
 */
export async function releaseAutomaticCheckoutRule(
  db: Database,
  orgId: string,
): Promise<WorkedTimeChange> {
  if (!hasClosedDaysProvider())
    throw new Error('The automatic check-out step needs period close registered first');
  const done = await withScope(db, systemActor(orgId), (s) => applyAutomaticCheckoutRule(s));
  console.info(
    `[release] attendance check-out rule org=${orgId} affected=${done.affected} days=${done.changed} worse=${done.worse} skipped=${done.skipped} left=${done.left} closed_left=${done.closed}`,
  );
  return done;
}

export type WorseDay = PersonLabel & {
  date: string;
  before: string;
  /** Null: the day could not be worked out again and still shows what it did. */
  after: string | null;
};

/**
 * The days a release worked out again that came out worse, or did not work out, for the people in
 * the caller's scope. All of them: a list cut short would hide days nobody else will find.
 */
export async function releaseWorseDays(s: ScopedSession): Promise<WorseDay[]> {
  const rows = await s.tx
    .select({ before: auditLog.before, after: auditLog.after, metadata: auditLog.metadata })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, s.actor.orgId),
        or(
          and(eq(auditLog.action, ACTION), sql`${auditLog.metadata} ->> 'worse' = 'true'`),
          eq(auditLog.action, SKIPPED_ACTION),
        ),
      ),
    )
    .orderBy(desc(auditLog.seq));
  const found = rows.map((r) => ({
    personId: String((r.metadata as Record<string, unknown>).personId),
    date: String((r.metadata as Record<string, unknown>).workDate),
    before: String((r.before as Record<string, unknown>).status),
    after: r.after ? String((r.after as Record<string, unknown>).status) : null,
  }));
  const may = await peopleInScope(
    s,
    found.map((x) => x.personId),
    p['attendance.device.read'],
  );
  const labels = await personLabels(s, [...may]);
  // Newest first, so a day told twice (the step run again) shows once, as it stands now.
  const once = new Map<string, (typeof found)[number]>();
  for (const x of found)
    if (may.has(x.personId) && !once.has(dayKey(x.personId, x.date)))
      once.set(dayKey(x.personId, x.date), x);
  return [...once.values()].map(({ personId, ...day }) => ({ ...day, ...labels.get(personId)! }));
}
