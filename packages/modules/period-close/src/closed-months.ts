import { and, desc, eq, lte } from '@solarhr/db/orm';
import { periodClosePeriods, periodCloseSnapshotPeople, periodCloseSnapshots } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';

/* What a closed month holds for one person, now or as it stood when they were paid. */

type SnapshotPersonRow = typeof periodCloseSnapshotPeople.$inferSelect;

/** What a closed month holds for one person, at its current version; null while it is open. */
export async function closedPersonMonth(
  t: ScopedSession,
  input: { personId: string; legalEntityId: string; periodFrom: string },
): Promise<SnapshotPersonRow | null> {
  const [found] = await t.tx
    .select({ person: periodCloseSnapshotPeople })
    .from(periodCloseSnapshotPeople)
    .innerJoin(
      periodCloseSnapshots,
      eq(periodCloseSnapshots.id, periodCloseSnapshotPeople.snapshotId),
    )
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseSnapshotPeople.periodId))
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, t.actor.orgId),
        eq(periodCloseSnapshotPeople.personId, input.personId),
        eq(periodClosePeriods.legalEntityId, input.legalEntityId),
        eq(periodClosePeriods.fromDate, input.periodFrom),
        eq(periodClosePeriods.status, 'closed'),
        eq(periodCloseSnapshots.version, periodClosePeriods.currentVersion),
      ),
    );
  return found?.person ?? null;
}

/** What the month held for a person as it was last closed at a moment; null if not closed by then. */
export async function personMonthAsOf(
  t: ScopedSession,
  input: { personId: string; legalEntityId: string; periodFrom: string; at: Date },
): Promise<SnapshotPersonRow | null> {
  const [found] = await t.tx
    .select({ person: periodCloseSnapshotPeople })
    .from(periodCloseSnapshotPeople)
    .innerJoin(
      periodCloseSnapshots,
      eq(periodCloseSnapshots.id, periodCloseSnapshotPeople.snapshotId),
    )
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseSnapshotPeople.periodId))
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, t.actor.orgId),
        eq(periodCloseSnapshotPeople.personId, input.personId),
        eq(periodClosePeriods.legalEntityId, input.legalEntityId),
        eq(periodClosePeriods.fromDate, input.periodFrom),
        lte(periodCloseSnapshots.createdAt, input.at),
      ),
    )
    .orderBy(desc(periodCloseSnapshots.version))
    .limit(1);
  return found?.person ?? null;
}

/** Whether a month as it now stands holds more overtime or holiday work than it did. */
export function holdsMore(now: SnapshotPersonRow, before: SnapshotPersonRow): boolean {
  // A rejected month pays no statutory minutes, whatever it records: a rejection taken back is more.
  const paid = (row: SnapshotPersonRow) =>
    row.overtimeStatutory && !row.overtimeStatutory.rejected ? row.overtimeStatutory.minutes : 0;
  return (
    now.overtimeMinutes > before.overtimeMinutes ||
    now.holidayWork.length > before.holidayWork.length ||
    paid(now) > paid(before)
  );
}

/** Whether a closed month holds anything paid as overtime or holiday work for the person. */
export function paysExtra(row: SnapshotPersonRow): boolean {
  const statute = row.overtimeStatutory;
  return (
    row.overtimeMinutes > 0 ||
    row.holidayWork.length > 0 ||
    Boolean(
      statute &&
      !statute.rejected &&
      (statute.statutoryFloor || statute.statutoryHours) &&
      statute.minutes > 0,
    )
  );
}
