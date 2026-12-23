import { and, eq, isNull } from '@solarhr/db/orm';
import { backupDocumentObjects, documentVersions } from '@solarhr/db';
import { withScope, systemActor, type ScopedSession } from '@solarhr/core';
import type { BackupContext } from './context';
import { sha256 } from './seal';

export interface ObjectEntry {
  key: string;
  size: number;
  sha256: string;
}

/**
 * A module that keeps objects in the bucket outside the document store (WP-53's confidential
 * attachments, for one) lists them here so they are backed up and copied like any other object. Keys are
 * opaque to the backup: they are never shown, logged or put in the manifest, and the screen only ever
 * gets counts and a total size over everything together, never a breakdown by source or prefix.
 */
const sources = new Map<string, (s: ScopedSession) => Promise<ObjectEntry[]>>();
export function registerBackupObjectSource(
  name: string,
  list: (s: ScopedSession) => Promise<ObjectEntry[]>,
): void {
  sources.set(name, list);
}

export interface DocumentSweep {
  objects: number;
  totalBytes: number;
  copiedToSecond: number;
  newlyCopied: number;
  missing: number;
}

/**
 * Documents live in the bucket, not the database. Every night each document object is listed with
 * its size and checksum (the ones the document store recorded), checked to still exist, and, when a
 * second bucket is set, copied there if it is new. Nothing is ever deleted from either bucket here.
 */
export async function sweepDocumentObjects(
  ctx: BackupContext,
  runId: string | null,
): Promise<DocumentSweep> {
  const versions = await withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
    const own = await s.tx
      .select({
        key: documentVersions.storageKey,
        size: documentVersions.sizeBytes,
        sha: documentVersions.sha256,
      })
      .from(documentVersions)
      .where(and(eq(documentVersions.orgId, ctx.orgId), isNull(documentVersions.purgedAt)));
    const more: { key: string; size: number; sha: string }[] = [];
    for (const list of sources.values()) {
      for (const entry of await list(s))
        more.push({ key: entry.key, size: entry.size, sha: entry.sha256 });
    }
    return [...own, ...more];
  });
  const known = await withScope(ctx.db, systemActor(ctx.orgId), (s) =>
    s.tx.select().from(backupDocumentObjects).where(eq(backupDocumentObjects.orgId, ctx.orgId)),
  );
  const byKey = new Map(known.map((row) => [row.storageKey, row]));
  const sweep: DocumentSweep = {
    objects: versions.length,
    totalBytes: 0,
    copiedToSecond: 0,
    newlyCopied: 0,
    missing: 0,
  };
  const now = ctx.now();
  for (const version of versions) {
    sweep.totalBytes += version.size;
    let problem: string | null = null;
    let copiedAt = byKey.get(version.key)?.copiedAt ?? null;
    const head = await ctx.primary.head(version.key);
    if (!head) {
      problem = 'The object is not in the bucket.';
    } else if (ctx.second && !copiedAt) {
      const bytes = await ctx.primary.get(version.key);
      if (!bytes) {
        problem = 'The object is not in the bucket.';
      } else if (sha256(bytes) !== version.sha) {
        problem = 'The object in the bucket does not match its recorded checksum.';
      } else {
        await ctx.second.put(version.key, bytes, { contentType: 'application/octet-stream' });
        copiedAt = now;
        sweep.newlyCopied += 1;
      }
    }
    if (problem) sweep.missing += 1;
    if (copiedAt) sweep.copiedToSecond += 1;
    await withScope(ctx.db, systemActor(ctx.orgId), (s) =>
      s.tx
        .insert(backupDocumentObjects)
        .values({
          orgId: ctx.orgId,
          storageKey: version.key,
          sizeBytes: version.size,
          sha256: version.sha,
          firstRunId: runId,
          lastSeenAt: now,
          copiedAt,
          problem,
        })
        .onConflictDoUpdate({
          target: [backupDocumentObjects.orgId, backupDocumentObjects.storageKey],
          set: {
            sizeBytes: version.size,
            sha256: version.sha,
            lastSeenAt: now,
            copiedAt,
            problem,
          },
        }),
    );
  }
  return sweep;
}
