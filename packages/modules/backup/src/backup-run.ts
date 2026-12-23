import { createHash, randomUUID } from 'node:crypto';
import { and, eq, isNull, desc } from '@solarhr/db/orm';
import { backupRuns } from '@solarhr/db';
import { businessDate, systemActor, withScope, writeAudit } from '@solarhr/core';
import type { ObjectUpload, StreamingObjectStore } from '@solarhr/core/storage';
import { BACKUP_PREFIX, UPLOAD_PART_BYTES } from './constants';
import type { BackupContext } from './context';
import { takeDump } from './dump';
import { BackupError } from './errors';
import { sweepDocumentObjects } from './documents';
import type { BackupManifest } from './manifest';
import { selectKeep } from './retention';
import { scrubToolText } from './pg-tools';
import { keyFingerprint } from './seal';
import { readRetention } from './settings';

/** Copies one object between buckets a piece at a time (a part of memory, not the object). */
async function copyStreaming(
  from: StreamingObjectStore,
  to: StreamingObjectStore,
  key: string,
): Promise<void> {
  const source = await from.getStream(key);
  if (!source) throw new BackupError('dump_missing', 'The backup file is not in the bucket.');
  const upload = await to.startUpload(
    key,
    { contentType: 'application/octet-stream' },
    UPLOAD_PART_BYTES,
  );
  try {
    for await (const piece of source) await upload.write(piece);
    await upload.complete();
  } catch (error) {
    await upload.abort();
    throw error;
  }
}

const stamp = (at: Date) =>
  at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');

export interface BackupOutcome {
  runId: string;
  status: 'ok' | 'failed';
  error: string | null;
  secondCopy: boolean;
  pruned: number;
}

function messageOf(error: unknown): string {
  if (error instanceof BackupError) return error.message;
  return 'The backup stopped on an unexpected error (it is in the worker log).';
}

/**
 * One nightly backup: sweep the document objects, dump the database in one snapshot, seal the dump
 * with the site's backup key, put it and its manifest under `backups/` (and in the second bucket when
 * there is one), record the run, then prune what retention no longer keeps. A failure is recorded on
 * the run and returned; it never leaves a half-written object listed as a backup.
 */
export async function runBackup(ctx: BackupContext): Promise<BackupOutcome> {
  const runId = randomUUID();
  const startedAt = ctx.now();
  await withScope(ctx.db, systemActor(ctx.orgId), (s) =>
    s.tx
      .insert(backupRuns)
      .values({ id: runId, orgId: ctx.orgId, kind: 'backup', status: 'running', startedAt }),
  );
  try {
    // The sweep never prevents the dump: if it fails as a whole, the dump is taken and the failure is shown.
    const sweep = await sweepDocumentObjects(ctx, runId).catch((error: unknown) => {
      console.error(`[worker] backup: document sweep failed: ${scrubToolText(String(error))}`);
      return { objects: 0, totalBytes: 0, copiedToSecond: 0, newlyCopied: 0, missing: 1 };
    });
    const folder = `${BACKUP_PREFIX}${stamp(startedAt)}-${runId.slice(0, 8)}/`;
    const objectKey = `${folder}dump.shrbak`;
    const manifestKey = `${folder}manifest.json`;
    // pg_dump → sealer → multipart upload, a piece at a time: memory holds about one part, never the dump.
    // Nothing is visible under the key until the upload completes; a failure aborts it and leaves nothing.
    const hash = createHash('sha256');
    let sizeBytes = 0;
    let upload: ObjectUpload;
    try {
      upload = await ctx.primary.startUpload(
        objectKey,
        { contentType: 'application/octet-stream' },
        UPLOAD_PART_BYTES,
      );
    } catch {
      throw new BackupError('storage_failed', 'The backup could not be written to the bucket.');
    }
    let dump;
    try {
      dump = await takeDump(ctx.db, ctx.databaseUrl, ctx.tools, ctx.keys.current, async (chunk) => {
        hash.update(chunk);
        sizeBytes += chunk.length;
        await upload.write(chunk);
      });
      await upload.complete();
    } catch (error) {
      await upload.abort();
      if (error instanceof BackupError) throw error;
      throw new BackupError('storage_failed', 'The backup could not be written to the bucket.');
    }
    const checksum = hash.digest('hex');
    const manifest: BackupManifest = {
      format: 1,
      runId,
      createdAt: startedAt.toISOString(),
      serverMajor: dump.serverMajor,
      migrationLevel: dump.migrationLevel,
      tables: dump.tables,
      audit: dump.audit,
      dump: { objectKey, sizeBytes, checksum, plainBytes: dump.plainBytes },
      keyId: ctx.keys.current.id,
      keyFingerprint: keyFingerprint(ctx.keys.current.key),
      ownerRole: dump.ownerRole,
      documents: {
        objects: sweep.objects,
        totalBytes: sweep.totalBytes,
        copiedToSecond: sweep.copiedToSecond,
        missing: sweep.missing,
      },
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
    try {
      await ctx.primary.put(manifestKey, manifestBytes, { contentType: 'application/json' });
    } catch {
      await ctx.primary.delete(objectKey).catch(() => undefined);
      throw new BackupError('storage_failed', 'The backup could not be written to the bucket.');
    }
    let secondCopy = false;
    let warning: string | null = null;
    if (ctx.second) {
      try {
        await copyStreaming(ctx.primary, ctx.second, objectKey);
        await ctx.second.put(manifestKey, manifestBytes, { contentType: 'application/json' });
        secondCopy = true;
      } catch {
        warning = 'The backup is in the site bucket, but copying it to the second bucket failed.';
      }
    }
    await withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
      await s.tx
        .update(backupRuns)
        .set({
          status: 'ok',
          finishedAt: ctx.now(),
          objectKey,
          manifestKey,
          sizeBytes,
          checksum,
          keyFingerprint: manifest.keyFingerprint,
          migrationLevel: manifest.migrationLevel.count,
          manifest,
          secondCopy,
          error: warning,
        })
        .where(eq(backupRuns.id, runId));
      await writeAudit(s.tx, s.actor, {
        action: 'backup.complete',
        entityType: 'backup.run',
        entityId: runId,
        after: {
          sizeBytes,
          secondCopy,
          migrationLevel: manifest.migrationLevel.count,
        },
      });
    });
    const pruned = await pruneBackups(ctx).catch(() => 0);
    return { runId, status: 'ok', error: warning, secondCopy, pruned };
  } catch (error) {
    if (!(error instanceof BackupError)) {
      console.error(`[worker] backup: unexpected error: ${scrubToolText(String(error))}`);
    }
    const text = messageOf(error);
    await withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
      await s.tx
        .update(backupRuns)
        .set({ status: 'failed', finishedAt: ctx.now(), error: text })
        .where(eq(backupRuns.id, runId));
      await writeAudit(s.tx, s.actor, {
        action: 'backup.fail',
        entityType: 'backup.run',
        entityId: runId,
        metadata: { reason: text },
      });
    });
    return { runId, status: 'failed', error: text, secondCopy: false, pruned: 0 };
  }
}

/**
 * Removes the backups retention no longer keeps. Only objects the run rows list are deleted, and
 * only when their key is under the backup prefix: the bucket is never listed or swept, so a document
 * or any other object can not be touched. The run row stays, marked pruned.
 */
export async function pruneBackups(ctx: BackupContext): Promise<number> {
  const { runs, policy, tested } = await withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
    const policy = await readRetention(s);
    const runs = await s.tx
      .select()
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.orgId, ctx.orgId),
          eq(backupRuns.kind, 'backup'),
          eq(backupRuns.status, 'ok'),
          isNull(backupRuns.prunedAt),
        ),
      )
      .orderBy(desc(backupRuns.startedAt));
    const tests = await s.tx
      .select({ tested: backupRuns.testedRunId })
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.orgId, ctx.orgId),
          eq(backupRuns.kind, 'restore_test'),
          eq(backupRuns.status, 'ok'),
        ),
      );
    return { runs, policy, tested: new Set(tests.map((t) => t.tested)) };
  });
  const keep = selectKeep(
    runs.map((run) => ({
      id: run.id,
      day: businessDate(ctx.timezone, run.startedAt),
      startedAt: run.startedAt,
      restoreTested: tested.has(run.id),
    })),
    policy,
  );
  let pruned = 0;
  for (const run of runs) {
    if (keep.has(run.id)) continue;
    const keys = [run.objectKey, run.manifestKey].filter((k): k is string => Boolean(k));
    // Only what this run row lists, and only under the backup prefix.
    if (keys.some((key) => !key.startsWith(BACKUP_PREFIX))) continue;
    for (const key of keys) {
      await ctx.primary.delete(key);
      if (ctx.second) await ctx.second.delete(key);
    }
    await withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
      await s.tx.update(backupRuns).set({ prunedAt: ctx.now() }).where(eq(backupRuns.id, run.id));
      await writeAudit(s.tx, s.actor, {
        action: 'backup.prune',
        entityType: 'backup.run',
        entityId: run.id,
      });
    });
    pruned += 1;
  }
  return pruned;
}
