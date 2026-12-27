import { and, eq, isNull, lt, sql } from '@solarhr/db/orm';
import {
  attendanceCheckIns,
  attendancePositions,
  documents,
  orgs,
  type Database,
} from '@solarhr/db';
import { businessDate, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { confirmPurge, type DocumentDeps } from '@solarhr/core/documents';
import { orgTimeZone } from './compute';
import { AUDIT } from './constants';
import { addDays } from './engine';
import { retentionDaysOf } from './positions';

/*
 * Retention of positions. Once a day's positions are older than the company's period they are
 * deleted, with the check-in photos of that day. The punch keeps its result, distance and accuracy;
 * the check-in keeps its place name and note. Nothing is left of a deleted position but the count in
 * the sweep's audit row. The database lets only a transaction that says it is this sweep delete a
 * position, and only one past the period (migration guard). Database backups keep what they held
 * until they expire.
 *
 * Positions are deleted and committed first; each photo is then purged on its own, so one the object
 * store keeps refusing holds back neither the positions nor the other photos.
 */

export interface LocationSweepResult {
  positions: number;
  photos: number;
  errors: number;
}

/** Deletes what is past the period and names the photos of those days still to be purged. */
async function sweepPositions(
  s: ScopedSession,
  now: Date,
): Promise<{ positions: number; photos: string[] }> {
  const days = await retentionDaysOf(s);
  if (days === null) return { positions: 0, photos: [] };
  // A position of exactly the period's age is still kept.
  const before = addDays(businessDate(await orgTimeZone(s), now), -days);

  await s.tx.execute(sql`select set_config('solarhr.location_sweep', 'on', true)`);
  const gone = await s.tx
    .delete(attendancePositions)
    .where(
      and(eq(attendancePositions.orgId, s.actor.orgId), lt(attendancePositions.workDate, before)),
    )
    .returning({ id: attendancePositions.id });
  await s.tx.execute(sql`select set_config('solarhr.location_sweep', '', true)`);
  if (gone.length > 0) await auditSweep(s, { positions: gone.length, before });

  const photos = await s.tx
    .select({ documentId: documents.id })
    .from(attendanceCheckIns)
    .innerJoin(documents, eq(documents.id, attendanceCheckIns.photoDocumentId))
    .where(
      and(
        eq(attendanceCheckIns.orgId, s.actor.orgId),
        lt(attendanceCheckIns.workDate, before),
        isNull(documents.purgedAt),
      ),
    );
  return { positions: gone.length, photos: photos.map((row) => row.documentId) };
}

async function auditSweep(s: ScopedSession, counts: Record<string, number | string>) {
  await s.audit({
    action: 'attendance.location.sweep',
    entityType: AUDIT.locationSweep,
    entityId: s.actor.orgId,
    metadata: counts,
  });
}

async function purgePhoto(
  s: ScopedSession,
  documentId: string,
  now: Date,
  deps: DocumentDeps,
): Promise<void> {
  await s.tx
    .update(documents)
    .set({ status: 'purge_due', purgeMarkedAt: now })
    .where(and(eq(documents.orgId, s.actor.orgId), eq(documents.id, documentId)));
  await confirmPurge(
    s,
    { documentIds: [documentId], reason: 'Past the retention period of check-in locations' },
    deps,
  );
}

/** The error's kind only: a message can quote the row or the object it failed on. */
function failed(what: string, error: unknown): void {
  console.error(`[attendance] location retention: ${what} failed`, (error as Error).name);
}

/** Removes what is past the period, one organisation at a time. A late or repeated run is harmless. */
export async function runLocationRetentionSweep(
  db: Database,
  options: { now: Date; deps?: DocumentDeps },
): Promise<LocationSweepResult> {
  const result: LocationSweepResult = { positions: 0, photos: 0, errors: 0 };
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    let due: string[] = [];
    try {
      const done = await withScope(db, systemActor(org.id), (s) => sweepPositions(s, options.now));
      result.positions += done.positions;
      due = done.photos;
    } catch (error) {
      result.errors += 1;
      failed('positions', error);
    }
    let purged = 0;
    for (const documentId of due) {
      try {
        await withScope(db, systemActor(org.id), (s) =>
          purgePhoto(s, documentId, options.now, options.deps ?? {}),
        );
        purged += 1;
      } catch (error) {
        result.errors += 1;
        failed('a photo', error);
      }
    }
    if (purged > 0) {
      result.photos += purged;
      // The photos are gone either way: a count that cannot be written must not stop the others.
      try {
        await withScope(db, systemActor(org.id), (s) => auditSweep(s, { photos: purged }));
      } catch (error) {
        result.errors += 1;
        failed('the photo count', error);
      }
    }
  }
  return result;
}
