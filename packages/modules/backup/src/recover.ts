import { and, eq, isNotNull, or } from '@solarhr/db/orm';
import { backupRuns } from '@solarhr/db';
import { systemActor, withScope, writeAudit } from '@solarhr/core';
import { BACKUP_PREFIX } from './constants';
import type { BackupContext } from './context';
import { dropScratch } from './restore-test';
import { scrubToolText } from './pg-tools';

export interface RecoverOutcome {
  scratchDropped: number;
  runsFailed: number;
  uploadsAborted: number;
}

/**
 * What a worker that stopped in the middle of a run left behind, cleaned up at the next look at the
 * clock (called under the tick's lock, so no run of a live worker is in progress):
 * - a restore test's scratch database (a full copy of production) is dropped through the guard, by
 *   the name written on its run before the database was made; a drop that fails is logged and tried
 *   again next time, never forgotten;
 * - a run still marked running is marked failed, in words;
 * - a multipart upload that was never finished is aborted (nothing under `backups/` points to it).
 */
export async function recoverInterrupted(ctx: BackupContext): Promise<RecoverOutcome> {
  const outcome: RecoverOutcome = { scratchDropped: 0, runsFailed: 0, uploadsAborted: 0 };
  const rows = await withScope(ctx.db, systemActor(ctx.orgId), (s) =>
    s.tx
      .select()
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.orgId, ctx.orgId),
          or(eq(backupRuns.status, 'running'), isNotNull(backupRuns.scratchDatabase)),
        ),
      ),
  );
  for (const row of rows) {
    if (row.scratchDatabase) {
      try {
        await dropScratch(ctx, row.scratchDatabase, new Set([row.scratchDatabase]));
        await withScope(ctx.db, systemActor(ctx.orgId), (s) =>
          s.tx.update(backupRuns).set({ scratchDatabase: null }).where(eq(backupRuns.id, row.id)),
        );
        outcome.scratchDropped += 1;
      } catch (error) {
        console.error(
          `[worker] backup: could not drop leftover scratch database ${row.scratchDatabase}: ${scrubToolText(String(error))}`,
        );
      }
    }
    if (row.status === 'running') {
      await withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await s.tx
          .update(backupRuns)
          .set({
            status: 'failed',
            finishedAt: ctx.now(),
            error: 'The worker stopped during this run, so it did not finish.',
          })
          .where(eq(backupRuns.id, row.id));
        await writeAudit(s.tx, s.actor, {
          action: 'backup.interrupted',
          entityType: 'backup.run',
          entityId: row.id,
        });
      });
      outcome.runsFailed += 1;
    }
  }
  const cutoff = new Date(ctx.now().getTime() - 6 * 3_600_000);
  for (const store of [ctx.primary, ctx.second]) {
    if (!store) continue;
    try {
      outcome.uploadsAborted += await store.abortStaleUploads(BACKUP_PREFIX, cutoff);
    } catch (error) {
      console.error(
        `[worker] backup: could not abort stale uploads: ${scrubToolText(String(error))}`,
      );
    }
  }
  return outcome;
}
