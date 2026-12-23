import { and, count, desc, eq, isNull, sql } from '@solarhr/db/orm';
import { backupDocumentObjects, backupRuns } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { STALE_AFTER_HOURS } from './constants';
import { configGaps, type BackupConfig } from './context';
import type { RestoreCheck } from './manifest';
import { requireOrgWide } from './permissions';
import { readRetention } from './settings';

export interface BackupStatus {
  /** In demo mode backups are off and the screen says so. */
  mode: 'demo' | 'real';
  /** Message keys under `backup.gap.*`: what is not set up. */
  gaps: string[];
  lastBackup: {
    id: string;
    at: string;
    ageHours: number;
    sizeBytes: number | null;
    status: 'ok' | 'failed' | 'running';
    secondCopy: boolean;
    /** A restore test passed on this very backup: only then is it "good"; before that it is uploaded, not yet tested. */
    restoreTested: boolean;
    migrationLevel: number | null;
    error: string | null;
  } | null;
  /** The newest successful backup, when it is not the last one. */
  lastGood: { at: string; ageHours: number } | null;
  lastRestoreTest: {
    at: string;
    ageHours: number;
    status: 'ok' | 'failed' | 'running';
    testedRunId: string | null;
    checks: RestoreCheck[];
    error: string | null;
  } | null;
  stale: boolean;
  staleAfterHours: number;
  /** A second bucket is set, so a backup that did not reach it is a problem and not just a gap. */
  secondBucketSet: boolean;
  /** The newest restore test is more than a day old (or none yet while there is a backup), by stored times. */
  restoreOverdue: boolean;
  /** When the nightly backup and the restore test are due, in the organisation's own time zone. */
  schedule: { backupAt: string; restoreTestAt: string };
  retention: { keepDaily: number; keepWeekly: number; keepMonthly: number };
  kept: number;
  documents: { objects: number; totalBytes: number; copied: number; problems: number };
}

const hoursBetween = (a: Date, b: Date) =>
  Math.max(0, Math.floor((a.getTime() - b.getTime()) / 3_600_000));

/** The administrator's backup screen, as data. Permission and organisation-wide scope are checked here. */
export async function backupStatus(
  s: ScopedSession,
  config: BackupConfig,
  now: Date,
): Promise<BackupStatus> {
  requireOrgWide(s, 'backup.status.read');
  const [last] = await s.tx
    .select()
    .from(backupRuns)
    .where(and(eq(backupRuns.orgId, s.actor.orgId), eq(backupRuns.kind, 'backup')))
    .orderBy(desc(backupRuns.startedAt))
    .limit(1);
  const [good] = await s.tx
    .select()
    .from(backupRuns)
    .where(
      and(
        eq(backupRuns.orgId, s.actor.orgId),
        eq(backupRuns.kind, 'backup'),
        eq(backupRuns.status, 'ok'),
      ),
    )
    .orderBy(desc(backupRuns.startedAt))
    .limit(1);
  const [test] = await s.tx
    .select()
    .from(backupRuns)
    .where(and(eq(backupRuns.orgId, s.actor.orgId), eq(backupRuns.kind, 'restore_test')))
    .orderBy(desc(backupRuns.startedAt))
    .limit(1);
  const retention = await readRetention(s);
  const [kept] = await s.tx
    .select({ n: count() })
    .from(backupRuns)
    .where(
      and(
        eq(backupRuns.orgId, s.actor.orgId),
        eq(backupRuns.kind, 'backup'),
        eq(backupRuns.status, 'ok'),
        isNull(backupRuns.prunedAt),
      ),
    );
  const [docs] = await s.tx
    .select({
      objects: count(),
      bytes: sql<string>`coalesce(sum(${backupDocumentObjects.sizeBytes}), 0)::text`,
      copied: sql<string>`count(${backupDocumentObjects.copiedAt})::text`,
      problems: sql<string>`count(${backupDocumentObjects.problem})::text`,
    })
    .from(backupDocumentObjects)
    .where(
      and(eq(backupDocumentObjects.orgId, s.actor.orgId), isNull(backupDocumentObjects.purgedAt)),
    );
  const [passed] = last
    ? await s.tx
        .select({ id: backupRuns.id })
        .from(backupRuns)
        .where(
          and(
            eq(backupRuns.orgId, s.actor.orgId),
            eq(backupRuns.kind, 'restore_test'),
            eq(backupRuns.status, 'ok'),
            eq(backupRuns.testedRunId, last.id),
          ),
        )
        .limit(1)
    : [];
  const goodAge = good ? hoursBetween(now, good.startedAt) : null;
  const real = !config.demo;
  return {
    mode: real ? 'real' : 'demo',
    gaps: configGaps(config),
    lastBackup: last
      ? {
          id: last.id,
          at: last.startedAt.toISOString(),
          ageHours: hoursBetween(now, last.startedAt),
          sizeBytes: last.sizeBytes,
          status: last.status,
          secondCopy: last.secondCopy,
          restoreTested: passed !== undefined,
          migrationLevel: last.migrationLevel,
          error: last.error,
        }
      : null,
    lastGood:
      good && last && good.id !== last.id && goodAge !== null
        ? { at: good.startedAt.toISOString(), ageHours: goodAge }
        : null,
    lastRestoreTest: test
      ? {
          at: test.startedAt.toISOString(),
          ageHours: hoursBetween(now, test.startedAt),
          status: test.status,
          testedRunId: test.testedRunId,
          checks: (test.checks as RestoreCheck[] | null) ?? [],
          error: test.error,
        }
      : null,
    stale: real && (goodAge === null || goodAge > STALE_AFTER_HOURS),
    restoreOverdue:
      real &&
      good !== undefined &&
      (!test || now.getTime() - test.startedAt.getTime() > STALE_AFTER_HOURS * 3_600_000),
    schedule: { backupAt: retention.backupAt, restoreTestAt: retention.restoreTestAt },
    staleAfterHours: STALE_AFTER_HOURS,
    secondBucketSet: config.hasSecondBucket,
    retention: {
      keepDaily: retention.keepDaily,
      keepWeekly: retention.keepWeekly,
      keepMonthly: retention.keepMonthly,
    },
    kept: kept?.n ?? 0,
    documents: {
      objects: docs?.objects ?? 0,
      totalBytes: Number(docs?.bytes ?? 0),
      copied: Number(docs?.copied ?? 0),
      problems: Number(docs?.problems ?? 0),
    },
  };
}
