import { and, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  periodClosePeriods,
  periodCloseSnapshotPeople,
  periodCloseSnapshots,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { registerPeriodLock } from '@solarhr/module-attendance';

/*
 * The period lock. Attendance calls it for every punch, correction, recompute and (through leave)
 * every request, approval and conversion that touches a day. A day is locked when the person is in
 * the current snapshot of a closed period that covers it: people of other legal entities, other
 * people and open periods are never affected, so a closed period of one entity cannot lock another
 * package's days. A reopened period releases its days at once.
 */

type Range = { periodId: string; from: string; to: string };
const cache = new WeakMap<object, Map<string, Range[]>>();

/** Forgets what was read in this transaction (call after a period closes or reopens). */
export function forgetLocks(s: ScopedSession): void {
  cache.delete(s.tx);
}

async function rangesOf(s: ScopedSession, personId: string): Promise<Range[]> {
  let byPerson = cache.get(s.tx);
  if (!byPerson) {
    byPerson = new Map();
    cache.set(s.tx, byPerson);
  }
  const known = byPerson.get(personId);
  if (known) return known;
  const rows = await s.tx
    .select({
      periodId: periodClosePeriods.id,
      from: periodClosePeriods.fromDate,
      to: periodClosePeriods.toDate,
    })
    .from(periodCloseSnapshotPeople)
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseSnapshotPeople.periodId))
    .innerJoin(
      periodCloseSnapshots,
      and(
        eq(periodCloseSnapshots.id, periodCloseSnapshotPeople.snapshotId),
        eq(periodCloseSnapshots.version, periodClosePeriods.currentVersion),
      ),
    )
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, s.actor.orgId),
        eq(periodCloseSnapshotPeople.personId, personId),
        eq(periodClosePeriods.status, 'closed'),
      ),
    );
  byPerson.set(personId, rows);
  return rows;
}

/** The closed periods that contain a date for a person (empty when the day is open). */
export async function closedPeriodsOn(
  s: ScopedSession,
  query: { personId: string; date: string },
): Promise<Range[]> {
  return (await rangesOf(s, query.personId)).filter(
    (r) => r.from <= query.date && r.to >= query.date,
  );
}

export async function isDayClosed(
  s: ScopedSession,
  query: { personId: string; date: string },
): Promise<boolean> {
  return (await closedPeriodsOn(s, query)).length > 0;
}

/** Registers the lock with attendance (idempotent). Called when the package is imported. */
export function registerPeriodCloseLock(): void {
  registerPeriodLock((s, query) => isDayClosed(s, query));
}

/**
 * The days of the given people between two dates that lie in a closed period, for the attendance and
 * leave screens that show a "closed" marker. Reads as the caller: only people they may already see.
 */
export async function closedDays(
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string },
): Promise<{ personId: string; from: string; to: string }[]> {
  if (input.personIds.length === 0) return [];
  const rows = await s.tx
    .select({
      personId: periodCloseSnapshotPeople.personId,
      from: periodClosePeriods.fromDate,
      to: periodClosePeriods.toDate,
    })
    .from(periodCloseSnapshotPeople)
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseSnapshotPeople.periodId))
    .innerJoin(
      periodCloseSnapshots,
      and(
        eq(periodCloseSnapshots.id, periodCloseSnapshotPeople.snapshotId),
        eq(periodCloseSnapshots.version, periodClosePeriods.currentVersion),
      ),
    )
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, s.actor.orgId),
        eq(periodClosePeriods.status, 'closed'),
        inArray(periodCloseSnapshotPeople.personId, [...input.personIds]),
        lte(periodClosePeriods.fromDate, input.to),
        gte(periodClosePeriods.toDate, input.from),
      ),
    );
  return rows;
}
