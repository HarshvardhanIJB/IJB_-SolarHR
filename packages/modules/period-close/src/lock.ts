import { and, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  people,
  periodClosePeriods,
  periodCloseSnapshotPeople,
  periodCloseSnapshots,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  attendancePermissions,
  registerClosedDaysProvider,
  registerPeriodLock,
} from '@solarhr/module-attendance';
import { personCondition } from '@solarhr/module-people';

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

/**
 * The closed days of people between two dates, in a few queries however many people. With `hold`,
 * the period rows that cover the dates are share-locked to the end of the transaction first, so a
 * close under way is waited for (and then seen) and none can commit between this check and the
 * caller's write. Like `isDayClosed` it asks no permission: it says which days are closed, nothing
 * about them, to module code that has already decided who the caller may act on.
 */
export async function closedDatesOf(
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string; hold?: boolean },
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (input.personIds.length === 0) return out;
  const covering = and(
    eq(periodClosePeriods.orgId, s.actor.orgId),
    lte(periodClosePeriods.fromDate, input.to),
    gte(periodClosePeriods.toDate, input.from),
  );
  if (input.hold) {
    // One order for every caller, so two writers never wait on each other.
    await s.tx
      .select({ id: periodClosePeriods.id })
      .from(periodClosePeriods)
      .where(covering)
      .orderBy(periodClosePeriods.id)
      .for('share');
  }
  // A statement of its own: it sees what a close that was waited for has committed.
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
        covering,
        eq(periodClosePeriods.status, 'closed'),
        inArray(periodCloseSnapshotPeople.personId, [...input.personIds]),
      ),
    );
  for (const row of rows) {
    const dates = out.get(row.personId) ?? new Set<string>();
    const first = row.from > input.from ? row.from : input.from;
    const last = row.to < input.to ? row.to : input.to;
    for (
      let at = Date.parse(`${first}T00:00:00Z`);
      at <= Date.parse(`${last}T00:00:00Z`);
      at += 86_400_000
    ) {
      dates.add(new Date(at).toISOString().slice(0, 10));
    }
    out.set(row.personId, dates);
  }
  return out;
}

/** Registers the lock with attendance (idempotent). Called when the package is imported. */
export function registerPeriodCloseLock(): void {
  registerPeriodLock((s, query) => isDayClosed(s, query));
  // An import asks about many days at once, and holds the periods until it has written.
  registerClosedDaysProvider((s, query) => closedDatesOf(s, { ...query, hold: true }));
}

/**
 * The closed periods that overlap two dates for the given people, for the attendance and leave
 * screens that show a "closed" marker. Only people the caller may already see in attendance (their
 * own, their team's, or wider) are answered; anyone else is simply absent.
 */
export async function closedDays(
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string },
): Promise<{ personId: string; from: string; to: string }[]> {
  if (input.personIds.length === 0) return [];
  const visible = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        await personCondition(s, attendancePermissions['attendance.record.read']),
        inArray(people.id, [...input.personIds]),
      ),
    );
  if (visible.length === 0) return [];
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
        inArray(
          periodCloseSnapshotPeople.personId,
          visible.map((v) => v.id),
        ),
        lte(periodClosePeriods.fromDate, input.to),
        gte(periodClosePeriods.toDate, input.from),
      ),
    );
  return rows;
}
