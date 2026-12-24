import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { backupDocumentObjects, backupRuns, notifications } from '@solarhr/db';
import { getFieldCipher, systemActor, withScope } from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import { createMemoryObjectStore } from '@solarhr/core/storage';
import { runBackup } from './backup-run';
import { sweepDocumentObjects, registerBackupObjectSource, type ObjectEntry } from './documents';
import { recoverInterrupted } from './recover';
import { newScratchName } from './guard';
import { runBackupTick } from './tick';
import { runBackupWatch } from './watch';
import { backupStatus } from './status';
import { backupConfigFrom } from './context';
import { backupContextFor, pgToolsAvailable } from './testing';
import { sha256 } from './seal';

/*
 * The independent review of WP-64: each case below fails on the code that was reviewed and names what it
 * expects now. They share the pg 17 tools and a database with the other backup tests.
 */

const gate = await databaseTestGate();
const tools = gate.available ? await pgToolsAvailable() : false;

describe.skipIf(!gate.available || !tools)('backup review fixes (database)', () => {
  // The object source of this file: tests change what it lists.
  let listed: ObjectEntry[] = [];
  registerBackupObjectSource('review-test', async () => listed);

  const putObject = async (
    store: { put: (k: string, b: Buffer, o: { contentType: string }) => Promise<void> },
    key: string,
    text: string,
  ) => {
    const bytes = Buffer.from(text);
    await store.put(key, bytes, { contentType: 'application/octet-stream' });
    return { key, size: bytes.length, sha256: sha256(bytes) } satisfies ObjectEntry;
  };

  it('a document that cannot be checked or copied is recorded, and the database backup still runs', async () => {
    const t = await createSeededTestDatabase();
    try {
      const ctx = await backupContextFor(t);
      listed = [
        await putObject(ctx.primaryStore, 'documents/a-fine.bin', 'fine'),
        await putObject(ctx.primaryStore, 'documents/b-broken.bin', 'broken'),
      ];
      // The primary store fails on one object, and the second bucket refuses every document copy.
      const flakyPrimary = {
        ...ctx.primaryStore,
        head: async (key: string) => {
          if (key === 'documents/b-broken.bin') throw new Error('storage unavailable');
          return ctx.primaryStore.head(key);
        },
      };
      const flakySecond = {
        ...ctx.secondStore,
        put: async (key: string, bytes: Uint8Array, o: { contentType: string }) => {
          if (key.startsWith('documents/')) throw new Error('second provider down');
          return ctx.secondStore.put(key, bytes, o);
        },
      };
      const made = await runBackup({ ...ctx, primary: flakyPrimary, second: flakySecond });
      expect(made.status, made.error ?? '').toBe('ok');
      const [run] = await t.client.db
        .select()
        .from(backupRuns)
        .where(eq(backupRuns.id, made.runId));
      expect((run!.manifest as { documents: { missing: number } }).documents.missing).toBe(2);
      const rows = await t.client.db.select().from(backupDocumentObjects);
      expect(rows.filter((r) => r.problem !== null)).toHaveLength(2);
      // The watch says so, once.
      const watched = await runBackupWatch({ ...ctx, primary: flakyPrimary, second: flakySecond });
      expect(watched.problem).toBe('documents');

      // A sweep that fails as a whole (its object source throws) never prevents the dump either.
      registerBackupObjectSource('review-broken', async () => {
        throw new Error('source failed');
      });
      const again = await runBackup(ctx);
      expect(again.status, again.error ?? '').toBe('ok');
      registerBackupObjectSource('review-broken', async () => []);
    } finally {
      listed = [];
      await t.drop();
    }
  }, 300_000);

  it('copies again when the second bucket changes, and removes the copy of a purged document there', async () => {
    const t = await createSeededTestDatabase();
    try {
      const ctx = await backupContextFor(t, { secondId: 'bucket-a' });
      listed = [await putObject(ctx.primaryStore, 'documents/c.bin', 'copy me')];
      const first = await sweepDocumentObjects(ctx, null);
      expect(first.newlyCopied).toBe(1);
      expect(ctx.secondStore.objects.has('documents/c.bin')).toBe(true);
      expect((await sweepDocumentObjects(ctx, null)).newlyCopied).toBe(0);
      // The second bucket is replaced by another: the object is copied there as well.
      const other = createMemoryObjectStore();
      const moved = { ...ctx, second: other, secondId: 'bucket-b' };
      expect((await sweepDocumentObjects(moved, null)).newlyCopied).toBe(1);
      expect(other.objects.has('documents/c.bin')).toBe(true);
      // The document is purged for retention: its copy goes from the second bucket, the row is kept and no longer counted.
      listed = [];
      await sweepDocumentObjects(moved, null);
      expect(other.objects.has('documents/c.bin')).toBe(false);
      const [row] = await t.client.db.select().from(backupDocumentObjects);
      expect(row!.purgedAt).not.toBeNull();
      const admin = await t.actor('admin');
      const status = await withScope(t.client.db, admin, (s) =>
        backupStatus(
          s,
          backupConfigFrom({
            DEMO_MODE: false,
            BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
          } as never),
          new Date(),
        ),
      );
      expect(status.documents.objects).toBe(0);
    } finally {
      listed = [];
      await t.drop();
    }
  }, 300_000);

  it('two looks at once: one runs, the other is skipped', async () => {
    const t = await createSeededTestDatabase();
    try {
      const ctx = await backupContextFor(t, { now: () => new Date('2033-02-01T10:00:00Z') });
      const look = () => runBackupTick({ ...ctx, cipher: getFieldCipher() });
      const both = await Promise.all([look(), look()]);
      expect(both.filter((x) => x.skipped)).toHaveLength(1);
      const ran = both.find((x) => !x.skipped)!;
      expect(ran.backup?.status, ran.backup?.error ?? '').toBe('ok');
      const backups = await t.client.db
        .select()
        .from(backupRuns)
        .where(eq(backupRuns.kind, 'backup'));
      expect(backups).toHaveLength(1);
    } finally {
      await t.drop();
    }
  }, 300_000);

  it('cleans up what a worker that died left: a scratch database through the guard, a running row, stale uploads', async () => {
    const t = await createSeededTestDatabase();
    try {
      let aborted = 0;
      const ctx = await backupContextFor(t, { now: () => new Date('2033-03-01T10:00:00Z') });
      const primary = {
        ...ctx.primaryStore,
        abortStaleUploads: async (prefix: string) => {
          expect(prefix).toBe('backups/');
          aborted += 2;
          return 2;
        },
      };
      const name = newScratchName(new Date('2033-02-28T10:00:00Z'), 'deadbeef');
      await t.client.db.execute(sql.raw(`create database "${name}"`));
      const live = new URL(ctx.databaseUrl).pathname.slice(1);
      const insert = (scratch: string) =>
        withScope(t.client.db, systemActor(t.orgId), (s) =>
          s.tx
            .insert(backupRuns)
            .values({
              orgId: t.orgId,
              kind: 'restore_test',
              status: 'running',
              scratchDatabase: scratch,
            })
            .returning({ id: backupRuns.id }),
        );
      const [good] = await insert(name);
      // A row that names the live database (or anything that is not a scratch name) is never dropped.
      const [bad] = await insert(live);
      const out = await recoverInterrupted({ ...ctx, primary });
      expect(out.scratchDropped).toBe(1);
      expect(out.runsFailed).toBe(2);
      expect(out.uploadsAborted).toBeGreaterThanOrEqual(2);
      expect(aborted).toBe(2);
      const exists = async (n: string) =>
        (await t.client.db.execute(sql`select 1 from pg_database where datname = ${n}`)).rows
          .length;
      expect(await exists(name)).toBe(0);
      expect(await exists(live)).toBe(1);
      const rows = await t.client.db.select().from(backupRuns);
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.get(good!.id)).toMatchObject({ status: 'failed', scratchDatabase: null });
      expect(byId.get(good!.id)!.error).toMatch(/worker stopped/);
      // The refused one keeps its name, so it is shown and tried again, never forgotten or obeyed.
      expect(byId.get(bad!.id)!.scratchDatabase).toBe(live);
    } finally {
      await t.drop();
    }
  }, 300_000);

  it('says when the newest backup was never shown to restore, when tests lag, and on a missing second copy', async () => {
    const t = await createSeededTestDatabase();
    try {
      let now = new Date('2033-04-01T10:00:00Z');
      const ctx = await backupContextFor(t, { now: () => now });
      const made = await runBackup(ctx);
      expect(made.status).toBe('ok');
      const admin = await t.actor('admin');
      const config = backupConfigFrom({
        DEMO_MODE: false,
        BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      } as never);
      const before = await withScope(t.client.db, admin, (s) => backupStatus(s, config, now));
      expect(before.lastBackup?.restoreTested).toBe(false);
      // More than two days later, with a newer good backup and no passing restore test since the first.
      now = new Date('2033-04-03T12:00:00Z');
      const second = await runBackup(ctx);
      expect(second.status).toBe('ok');
      expect((await runBackupWatch(ctx)).problem).toBe('restore_stale');
      // The newest backup that did not reach the second bucket is said as well, in the same look.
      now = new Date('2033-04-03T13:00:00Z');
      const noSecond = {
        ...ctx,
        second: {
          ...ctx.secondStore,
          startUpload: async () => {
            throw new Error('second provider down');
          },
        },
      };
      const third = await runBackup(noSecond);
      expect(third.status).toBe('ok');
      expect(third.secondCopy).toBe(false);
      await runBackupWatch(noSecond);
      const told = JSON.stringify(
        await t.client.db.select().from(notifications).where(eq(notifications.orgId, t.orgId)),
      );
      expect(told).toMatch(/second bucket/i);
    } finally {
      await t.drop();
    }
  }, 300_000);

  it('a finished run is never edited, though retention may mark it pruned', async () => {
    const t = await createSeededTestDatabase();
    try {
      const ctx = await backupContextFor(t);
      const made = await runBackup(ctx);
      expect(made.status).toBe('ok');
      await expect(
        t.client.pool.query(`update backup_runs set error = 'changed' where id = $1`, [made.runId]),
      ).rejects.toThrow(/never edited/);
      await expect(
        t.client.pool.query(`update backup_runs set status = 'failed' where id = $1`, [made.runId]),
      ).rejects.toThrow(/never edited/);
      await t.client.pool.query(`update backup_runs set pruned_at = now() where id = $1`, [
        made.runId,
      ]);
    } finally {
      await t.drop();
    }
  }, 300_000);
});
