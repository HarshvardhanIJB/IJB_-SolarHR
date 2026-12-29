import { and, desc, eq, gte, lt, ne, or, sql } from '@solarhr/db/orm';
import { attendanceDailyRecords, attendancePunches, auditLog, type Database } from '@solarhr/db';
import { systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { recomputeDays } from './compute';
import { AUDIT } from './constants';
import { statusRank } from './device-effect';
import { closedDays, hasClosedDaysProvider } from './device-seams';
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

const AUTO_KEY = /^auto:[^:]+:(\d{4}-\d{2}-\d{2})$/;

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
}

const recordOf = async (s: ScopedSession, personId: string, date: string) => {
  const [row] = await s.tx
    .select()
    .from(attendanceDailyRecords)
    .where(
      and(
        eq(attendanceDailyRecords.orgId, s.actor.orgId),
        eq(attendanceDailyRecords.personId, personId),
        eq(attendanceDailyRecords.workDate, date),
      ),
    );
  return row ?? null;
};

export async function applyAutomaticCheckoutRule(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<WorkedTimeChange> {
  const automatic = await s.tx
    .select({
      personId: attendancePunches.personId,
      at: attendancePunches.punchedAt,
      key: attendancePunches.idempotencyKey,
    })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        eq(attendancePunches.source, 'system'),
        sql`${attendancePunches.idempotencyKey} like 'auto:%'`,
      ),
    )
    .orderBy(attendancePunches.punchedAt);
  const result: WorkedTimeChange = { affected: 0, changed: 0, closed: 0, worse: 0, skipped: 0 };
  for (const system of automatic) {
    const date = AUTO_KEY.exec(system.key)?.[1];
    if (!date) continue;
    const [own] = await s.tx
      .select({ id: attendancePunches.id })
      .from(attendancePunches)
      .where(
        and(
          eq(attendancePunches.orgId, s.actor.orgId),
          eq(attendancePunches.personId, system.personId),
          eq(attendancePunches.direction, 'out'),
          ne(attendancePunches.source, 'system'),
          lt(attendancePunches.punchedAt, system.at),
          gte(attendancePunches.punchedAt, new Date(system.at.getTime() - 86_400_000)),
        ),
      )
      .limit(1);
    if (!own) continue;
    const before = await recordOf(s, system.personId, date);
    // Only a day still showing the automatic time: so a second run finds nothing and writes nothing.
    if (!before || before.lastOutAt?.getTime() !== system.at.getTime()) continue;
    const closed = await closedDays(s, [{ personId: system.personId, date }]);
    if (closed.size > 0) {
      result.closed += 1;
      continue;
    }
    result.affected += 1;
    // The inputs are what they were, so the stored hash would call the record current.
    await s.tx
      .update(attendanceDailyRecords)
      .set({ inputHash: '' })
      .where(eq(attendanceDailyRecords.id, before.id));
    const done = await recomputeDays(s, {
      personIds: [system.personId],
      from: date,
      to: date,
      now: options.now ?? clockNow(),
    });
    const figures = (row: typeof before) => ({
      status: row.status,
      workedMinutes: row.workedMinutes,
      lastOutAt: row.lastOutAt?.toISOString() ?? null,
    });
    if (done.skipped > 0) {
      // Nothing tries it again by itself, and this step runs once: HR has to be told the day.
      result.skipped += 1;
      await s.audit({
        action: SKIPPED_ACTION,
        entityType: AUDIT.record,
        entityId: before.id,
        before: figures(before),
        metadata: { personId: system.personId, workDate: date },
      });
      continue;
    }
    const after = await recordOf(s, system.personId, date);
    if (
      !after ||
      (after.workedMinutes === before.workedMinutes &&
        after.lastOutAt?.getTime() === before.lastOutAt?.getTime())
    )
      continue;
    result.changed += 1;
    const worse = statusRank(after.status) < statusRank(before.status);
    if (worse) result.worse += 1;
    await s.audit({
      action: ACTION,
      entityType: AUDIT.record,
      entityId: before.id,
      before: figures(before),
      after: figures(after),
      metadata: {
        reason: AUTOMATIC_CHECKOUT_REASON,
        personId: system.personId,
        workDate: date,
        worse,
      },
    });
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
    `[release] attendance check-out rule org=${orgId} affected=${done.affected} days=${done.changed} worse=${done.worse} skipped=${done.skipped} closed_left=${done.closed}`,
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
 * The days a release worked out again that came out worse, or could not work out, for the people in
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
  return found
    .filter((x) => may.has(x.personId))
    .map(({ personId, ...day }) => ({ ...day, ...labels.get(personId)! }));
}
