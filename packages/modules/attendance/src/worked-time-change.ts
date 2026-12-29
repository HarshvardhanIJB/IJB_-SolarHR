import { and, eq, gte, lt, ne, sql } from '@solarhr/db/orm';
import { attendanceDailyRecords, attendancePunches } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { recomputeDays } from './compute';
import { AUDIT } from './constants';
import { isPeriodLocked } from './seams';

/*
 * Since WP-63a the automatic check-out no longer replaces a check-out the person made
 * (engine/day.ts). A day stored before that keeps the automatic time until something else makes it
 * be worked out again, and nothing would say why it moved. This does it deliberately, at a
 * release: the open days where an automatic check-out follows one of the person's own are worked
 * out again, and each change of worked time is audited with the reason. A closed day is never
 * touched. Run it where the period lock is registered.
 */

export const AUTOMATIC_CHECKOUT_REASON = 'automatic_checkout_rule';

const AUTO_KEY = /^auto:[^:]+:(\d{4}-\d{2}-\d{2})$/;

export interface WorkedTimeChange {
  /** Open days with an automatic check-out after one of the person's own. */
  affected: number;
  /** Of those, the days whose worked time or check-out moved. */
  changed: number;
  /** Such days left as they are because their period is closed. */
  closed: number;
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
  const result: WorkedTimeChange = { affected: 0, changed: 0, closed: 0 };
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
    if (!before) continue;
    if (await isPeriodLocked(s, { personId: system.personId, date })) {
      result.closed += 1;
      continue;
    }
    result.affected += 1;
    // The inputs are what they were, so the stored hash would call the record current.
    await s.tx
      .update(attendanceDailyRecords)
      .set({ inputHash: '' })
      .where(eq(attendanceDailyRecords.id, before.id));
    await recomputeDays(s, {
      personIds: [system.personId],
      from: date,
      to: date,
      now: options.now ?? clockNow(),
    });
    const after = await recordOf(s, system.personId, date);
    if (
      !after ||
      (after.workedMinutes === before.workedMinutes &&
        after.lastOutAt?.getTime() === before.lastOutAt?.getTime())
    )
      continue;
    result.changed += 1;
    const figures = (row: typeof before) => ({
      status: row.status,
      workedMinutes: row.workedMinutes,
      lastOutAt: row.lastOutAt?.toISOString() ?? null,
    });
    await s.audit({
      action: 'attendance.day.recomputed',
      entityType: AUDIT.record,
      entityId: before.id,
      before: figures(before),
      after: figures(after),
      metadata: {
        reason: AUTOMATIC_CHECKOUT_REASON,
        personId: system.personId,
        workDate: date,
      },
    });
  }
  return result;
}
