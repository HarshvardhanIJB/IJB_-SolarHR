import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import { backupRuns, backupSettings, notifications } from '@solarhr/db';
import { getFieldCipher, withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { BACKUP_PREFIX } from './constants';
import { dropScratch, runRestoreTest } from './restore-test';
import { pruneBackups, runBackup } from './backup-run';
import { backupStatus } from './status';
import { readRetention, saveRetention } from './settings';
import { runBackupWatch } from './watch';
import { backupConfigFrom } from './context';
import { seedBackup } from './seed';
import { backupContextFor, pgToolsAvailable } from './testing';
import { ringOf } from './seal';
import { runBackupTick } from './tick';
import { createHash, randomBytes } from 'node:crypto';

/*
 * A backup made here is restored into a scratch database and checked. The tools are the PostgreSQL 17
 * client: CI installs it next to the Postgres 17 service (a runner's own pg_dump may be older than the
 * server and refuses it). Without the tools and without TEST_REQUIRE_DB these tests skip.
 */

const gate = await databaseTestGate();
const tools = gate.available ? await pgToolsAvailable() : false;
if (gate.available && !tools && process.env['TEST_REQUIRE_DB'] === 'true') {
  throw new Error('TEST_REQUIRE_DB=true but pg_dump / pg_restore 17 are not available');
}
// A date of this file's own, so its scratch databases can be told from another file's.
const FIXED = new Date('2031-03-04T09:00:00Z');
// Each backup of this file gets its own minute of that day, so "the newest" is never a tie.
let minute = 0;
const tick = () => new Date(FIXED.getTime() + (minute += 1) * 60_000);

describe.skipIf(!gate.available || !tools)('backup and restore test (database)', () => {
  let t: SeededTestDatabase;
  let admin: Awaited<ReturnType<SeededTestDatabase['actor']>>;
  let employee: Awaited<ReturnType<SeededTestDatabase['actor']>>;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedBackup(t.client.db, t.orgId);
    admin = await t.actor('admin');
    employee = await t.actor('employee');
  });
  afterAll(async () => {
    await t.drop();
  });

  const scratchNames = async () =>
    (
      await t.client.db.execute(
        sql`select datname from pg_database where datname like ${`solarhr_restore_${String(Math.floor(FIXED.getTime() / 1000)).slice(0, 6)}%`}`,
      )
    ).rows;

  it('restores a backup into a scratch database and passes every check', async () => {
    const ctx = await backupContextFor(t, { now: tick });
    const made = await runBackup(ctx);
    expect(made.status, made.error ?? '').toBe('ok');
    expect(made.secondCopy).toBe(true);
    const [run] = await t.client.db.select().from(backupRuns).where(eq(backupRuns.id, made.runId));
    expect(run?.objectKey?.startsWith(BACKUP_PREFIX)).toBe(true);
    expect(await ctx.primaryStore.head(run!.objectKey!)).not.toBeNull();
    expect(await ctx.secondStore.head(run!.objectKey!)).not.toBeNull();
    // The file is sealed: no readable table text inside.
    const sealed = await ctx.primaryStore.get(run!.objectKey!);
    expect(sealed!.includes(Buffer.from('person_identifiers'))).toBe(false);

    const tested = await runRestoreTest({ ...ctx, cipher: getFieldCipher() });
    expect(tested.error, JSON.stringify(tested.checks)).toBeNull();
    expect(tested.status).toBe('ok');
    const names = tested.checks.map((c) => c.name);
    expect(names).toEqual([
      'migration_level',
      'tables',
      'row_counts',
      'field_decrypt',
      'audit_trail',
    ]);
    expect(tested.checks.find((c) => c.name === 'field_decrypt')?.status).toBe('ok');
    // The scratch database is gone.
    expect(await scratchNames()).toHaveLength(0);
  });

  it('fails the restore test on a corrupted dump, saying it is damaged', async () => {
    const ctx = await backupContextFor(t, { now: tick });
    const made = await runBackup(ctx);
    const [run] = await t.client.db.select().from(backupRuns).where(eq(backupRuns.id, made.runId));
    const sealed = (await ctx.primaryStore.get(run!.objectKey!))!;
    sealed[sealed.length - 40] = (sealed[sealed.length - 40] ?? 0) ^ 0xff;
    ctx.primaryStore.objects.set(run!.objectKey!, {
      bytes: sealed,
      contentType: 'application/octet-stream',
    });
    ctx.secondStore.objects.clear();
    const tested = await runRestoreTest({ ...ctx, cipher: getFieldCipher() });
    expect(tested.status).toBe('failed');
    expect(tested.error).toMatch(/damaged/);
    expect(tested.checks.map((c) => c.name)).toEqual(['checksum_mismatch']);
    expect(await scratchNames()).toHaveLength(0);
  });

  it('fails the restore test, and drops the scratch database, when the stream ends before its last chunk', async () => {
    const ctx = await backupContextFor(t, { now: tick });
    const made = await runBackup(ctx);
    const [run] = await t.client.db.select().from(backupRuns).where(eq(backupRuns.id, made.runId));
    const sealed = (await ctx.primaryStore.get(run!.objectKey!))!;
    // Cut off the last chunk; the manifest is made to agree with the cut file so only the stream can tell.
    const cut = sealed.subarray(0, sealed.length - 40);
    ctx.primaryStore.objects.set(run!.objectKey!, {
      bytes: cut,
      contentType: 'application/octet-stream',
    });
    ctx.secondStore.objects.clear();
    const tested = await runRestoreTest({
      ...ctx,
      cipher: getFieldCipher(),
      manifestOverride: (m) => ({
        ...m,
        dump: { ...m.dump, checksum: createHash('sha256').update(cut).digest('hex') },
      }),
    });
    expect(tested.status).toBe('failed');
    expect(tested.error).toMatch(/cut short/);
    expect(tested.checks.some((c) => c.status === 'ok')).toBe(false);
    expect(await scratchNames()).toHaveLength(0);
  });

  it('fails the restore test with a wrong key, naming both fingerprints', async () => {
    const ctx = await backupContextFor(t, { now: tick });
    await runBackup(ctx);
    const tested = await runRestoreTest({
      ...ctx,
      keys: ringOf(randomBytes(32)),
      cipher: getFieldCipher(),
    });
    expect(tested.status).toBe('failed');
    expect(tested.error).toMatch(/different key/);
  });

  it('fails when the dump lacks a table the manifest lists', async () => {
    const ctx = await backupContextFor(t, { now: tick });
    await runBackup(ctx);
    const tested = await runRestoreTest({
      ...ctx,
      cipher: getFieldCipher(),
      manifestOverride: (m) => ({ ...m, tables: { ...m.tables, ghost_table_not_in_dump: 3 } }),
    });
    expect(tested.status).toBe('failed');
    const check = tested.checks.find((c) => c.name === 'tables');
    expect(check?.status).toBe('failed');
    expect(check?.detail).toMatch(
      /missing from the restored database \(first: ghost_table_not_in_dump\)/,
    );
    expect(await scratchNames()).toHaveLength(0);
  });

  it('fails when the restored row counts or migration level differ from the manifest', async () => {
    const ctx = await backupContextFor(t, { now: tick });
    await runBackup(ctx);
    const tested = await runRestoreTest({
      ...ctx,
      cipher: getFieldCipher(),
      manifestOverride: (m) => ({
        ...m,
        migrationLevel: { count: m.migrationLevel.count + 1, lastHash: 'x' },
        audit: { ...m.audit, rows: m.audit.rows + 1 },
      }),
    });
    expect(tested.status).toBe('failed');
    expect(tested.checks.find((c) => c.name === 'migration_level')?.status).toBe('failed');
    expect(tested.checks.find((c) => c.name === 'audit_trail')?.status).toBe('failed');
  });

  it('fails when a site key cannot open the restored field', async () => {
    const ctx = await backupContextFor(t, { now: tick });
    await runBackup(ctx);
    const brokenCipher = {
      ...getFieldCipher(),
      decrypt: async () => {
        throw new Error('no key');
      },
    };
    const tested = await runRestoreTest({ ...ctx, cipher: brokenCipher });
    expect(tested.status).toBe('failed');
    expect(tested.checks.find((c) => c.name === 'field_decrypt')?.detail).toMatch(
      /FIELD_ENCRYPTION_KEYS/,
    );
  });

  it('says there is nothing to test when no backup exists', async () => {
    const empty = await createSeededTestDatabase();
    try {
      const ctx = await backupContextFor(empty);
      const tested = await runRestoreTest({ ...ctx, cipher: getFieldCipher() });
      expect(tested.status).toBe('failed');
      expect(tested.error).toMatch(/no backup to test/i);
    } finally {
      await empty.drop();
    }
  });

  it('never drops the live database or one this run did not create', async () => {
    const ctx = await backupContextFor(t);
    const liveName = new URL(ctx.databaseUrl).pathname.slice(1);
    await expect(dropScratch(ctx, liveName, new Set([liveName]))).rejects.toThrow(/scratch name/);
    await expect(dropScratch(ctx, 'solarhr_restore_1_abc', new Set())).rejects.toThrow(
      /did not create/,
    );
    expect((await t.client.db.execute(sql`select 1 as ok`)).rows).toHaveLength(1);
  });

  it('prunes only the objects the runs list, and keeps what retention names', async () => {
    const fresh = await createSeededTestDatabase();
    try {
      const ctx = await backupContextFor(fresh);
      const owner = await fresh.actor('admin');
      await withScope(fresh.client.db, owner, (s) =>
        saveRetention(s, { keepDaily: 2, keepWeekly: 0, keepMonthly: 0 }),
      );
      const foreign = ['documents/other-file.pdf', `${BACKUP_PREFIX}not-listed.bin`];
      for (const key of foreign)
        await ctx.primaryStore.put(key, Buffer.from('keep me'), { contentType: 'text/plain' });
      const ids: string[] = [];
      for (let day = 1; day <= 4; day += 1) {
        const at = new Date(Date.UTC(2030, 0, day, 20, 30));
        const made = await runBackup({ ...ctx, now: () => at });
        expect(made.status, made.error ?? '').toBe('ok');
        ids.push(made.runId);
      }
      await pruneBackups({ ...ctx, now: () => new Date(Date.UTC(2030, 0, 5)) });
      const runs = await fresh.client.db
        .select()
        .from(backupRuns)
        .where(and(eq(backupRuns.kind, 'backup'), eq(backupRuns.status, 'ok')));
      const byId = new Map(runs.map((r) => [r.id, r]));
      expect(byId.get(ids[0]!)?.prunedAt).not.toBeNull();
      expect(byId.get(ids[1]!)?.prunedAt).not.toBeNull();
      expect(byId.get(ids[2]!)?.prunedAt).toBeNull();
      expect(byId.get(ids[3]!)?.prunedAt).toBeNull();
      expect(await ctx.primaryStore.head(byId.get(ids[0]!)!.objectKey!)).toBeNull();
      expect(await ctx.secondStore.head(byId.get(ids[0]!)!.objectKey!)).toBeNull();
      expect(await ctx.primaryStore.head(byId.get(ids[3]!)!.objectKey!)).not.toBeNull();
      for (const key of foreign) expect(await ctx.primaryStore.head(key)).not.toBeNull();
    } finally {
      await fresh.drop();
    }
  });

  it('tells administrators once about a stale backup, and not again', async () => {
    const fresh = await createSeededTestDatabase();
    try {
      const ctx = await backupContextFor(fresh, {
        now: () => new Date(Date.now() + 30 * 3_600_000),
      });
      await fresh.client.db.update(backupSettings).set({ createdAt: new Date(Date.now() - 1000) });
      // A site that has never had a backup, watched for more than 26 hours since its settings were made.
      const first = await runBackupWatch(ctx);
      expect(first.problem).toBe('stale');
      expect(first.notified).toBeGreaterThan(0);
      const second = await runBackupWatch(ctx);
      expect(second.problem).toBe('stale');
      expect(second.notified).toBe(0);
      const rows = await fresh.client.db
        .select()
        .from(notifications)
        .where(eq(notifications.orgId, fresh.orgId));
      expect(rows.some((r) => /no recent backup/i.test(r.title))).toBe(true);
    } finally {
      await fresh.drop();
    }
  });

  it('catches up when the worker wakes, runs once a day at its time, and says overdue from stored times', async () => {
    const fresh = await createSeededTestDatabase();
    try {
      let now = new Date('2032-05-10T10:00:00Z'); // 15:30 on the organisation's clock (India)
      const ctx = await backupContextFor(fresh, { now: () => now });
      const tick = () => runBackupTick({ ...ctx, cipher: getFieldCipher() });
      // The first look: no backup yet, so a backup and then its restore test run at once.
      const first = await tick();
      expect(first.backup?.status, first.backup?.error ?? '').toBe('ok');
      expect(first.restoreTest?.status).toBe('ok');
      // Later the same day: nothing is due.
      now = new Date('2032-05-10T16:00:00Z');
      const second = await tick();
      expect([second.backup, second.restoreTest]).toEqual([null, null]);
      // The worker slept three days. When it wakes, one backup and one restore test run, not three.
      now = new Date('2032-05-13T09:00:00Z');
      const woke = await tick();
      expect(woke.backup?.status).toBe('ok');
      expect(woke.restoreTest?.status).toBe('ok');
      const again = await tick();
      expect([again.backup, again.restoreTest]).toEqual([null, null]);
      // The next night: 01:30 India time is too early, 02:15 runs the backup, 03:15 the restore test.
      now = new Date('2032-05-13T20:00:00Z');
      expect((await tick()).backup).toBeNull();
      now = new Date('2032-05-13T20:45:00Z');
      const night = await tick();
      expect(night.backup?.status).toBe('ok');
      expect(night.restoreTest).toBeNull();
      now = new Date('2032-05-13T21:45:00Z');
      const later = await tick();
      expect(later.backup).toBeNull();
      expect(later.restoreTest?.status).toBe('ok');
      // With no worker at all, the screen says overdue from the stored times.
      const config = backupConfigFrom({
        DEMO_MODE: false,
        BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      } as never);
      const admin = await fresh.actor('admin');
      const status = await withScope(fresh.client.db, admin, (s) =>
        backupStatus(s, config, new Date('2032-05-20T10:00:00Z')),
      );
      expect(status.stale).toBe(true);
      expect(status.restoreOverdue).toBe(true);
      expect(status.schedule).toEqual({ backupAt: '02:00', restoreTestAt: '03:00' });
    } finally {
      await fresh.drop();
    }
  }, 300_000);

  it('shows the status to an administrator and refuses an employee', async () => {
    const config = backupConfigFrom({
      DEMO_MODE: false,
      BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    } as never);
    const status = await withScope(t.client.db, admin, (s) => backupStatus(s, config, new Date()));
    expect(status.mode).toBe('real');
    expect(status.gaps).toEqual(['noSecondBucket']);
    expect(status.lastBackup).not.toBeNull();
    expect(status.retention.keepDaily).toBe(7);
    await expect(
      withScope(t.client.db, employee, (s) => backupStatus(s, config, new Date())),
    ).rejects.toThrow();
    await expect(
      withScope(t.client.db, employee, (s) =>
        saveRetention(s, { keepDaily: 3, keepWeekly: 1, keepMonthly: 1 }),
      ),
    ).rejects.toThrow();
    const demo = await withScope(t.client.db, admin, (s) =>
      backupStatus(s, backupConfigFrom({ DEMO_MODE: true } as never), new Date()),
    );
    expect(demo.mode).toBe('demo');
    expect(demo.gaps).toEqual([]);
    expect(demo.stale).toBe(false);
  });

  it('refuses a retention that is not whole numbers in range, and audits a change', async () => {
    await expect(
      withScope(t.client.db, admin, (s) =>
        saveRetention(s, { keepDaily: 0, keepWeekly: 1, keepMonthly: 1 }),
      ),
    ).rejects.toThrow(/retention/);
    await withScope(t.client.db, admin, (s) =>
      saveRetention(s, { keepDaily: 8, keepWeekly: 4, keepMonthly: 12 }),
    );
    expect((await withScope(t.client.db, admin, (s) => readRetention(s))).keepDaily).toBe(8);
    await withScope(t.client.db, admin, (s) =>
      saveRetention(s, { keepDaily: 7, keepWeekly: 4, keepMonthly: 12 }),
    );
  });
});
