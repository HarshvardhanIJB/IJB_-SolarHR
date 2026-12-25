import { and, eq, inArray, isNotNull, isNull, lt, sql } from '@solarhr/db/orm';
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
 */

export interface LocationSweepResult {
  positions: number;
  photos: number;
  errors: number;
}

async function sweepOrg(
  s: ScopedSession,
  now: Date,
  deps: DocumentDeps,
): Promise<{ positions: number; photos: number }> {
  const days = await retentionDaysOf(s);
  if (days === null) return { positions: 0, photos: 0 };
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

  const photos = await s.tx
    .select({ documentId: documents.id })
    .from(attendanceCheckIns)
    .innerJoin(documents, eq(documents.id, attendanceCheckIns.photoDocumentId))
    .where(
      and(
        eq(attendanceCheckIns.orgId, s.actor.orgId),
        isNotNull(attendanceCheckIns.photoDocumentId),
        lt(attendanceCheckIns.workDate, before),
        isNull(documents.purgedAt),
      ),
    );
  const documentIds = photos.map((row) => row.documentId);
  if (documentIds.length > 0) {
    await s.tx
      .update(documents)
      .set({ status: 'purge_due', purgeMarkedAt: now })
      .where(and(eq(documents.orgId, s.actor.orgId), inArray(documents.id, documentIds)));
    await confirmPurge(
      s,
      { documentIds, reason: 'Past the retention period of check-in locations' },
      deps,
    );
  }

  if (gone.length > 0 || documentIds.length > 0) {
    await s.audit({
      action: 'attendance.location.sweep',
      entityType: AUDIT.locationSweep,
      entityId: s.actor.orgId,
      metadata: { positions: gone.length, photos: documentIds.length, before },
    });
  }
  return { positions: gone.length, photos: documentIds.length };
}

/** Removes what is past the period, one organisation at a time. A late or repeated run is harmless. */
export async function runLocationRetentionSweep(
  db: Database,
  options: { now: Date; deps?: DocumentDeps },
): Promise<LocationSweepResult> {
  const result: LocationSweepResult = { positions: 0, photos: 0, errors: 0 };
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    try {
      const done = await withScope(db, systemActor(org.id), (s) =>
        sweepOrg(s, options.now, options.deps ?? {}),
      );
      result.positions += done.positions;
      result.photos += done.photos;
    } catch {
      result.errors += 1;
    }
  }
  return result;
}
