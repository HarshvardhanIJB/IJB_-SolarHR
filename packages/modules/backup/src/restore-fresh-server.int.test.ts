import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { eq } from '@solarhr/db/orm';
import { backupRuns } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { runBackup } from './backup-run';
import { restoreSealedFile } from './restore-file';
import { backupContextFor, pgToolsAvailable } from './testing';
import type { BackupManifest } from './manifest';

/*
 * The written restore steps, proved: a backup of a test database is restored with the library alone
 * onto a SECOND server that has none of this site's roles (CI starts one and names it in
 * RESTORE_SERVER_URL). After it, the application role can read a row with its organisation set, so the
 * grants and row-level-security policies came across.
 */

const gate = await databaseTestGate();
const tools = gate.available ? await pgToolsAvailable() : false;
const server = process.env['RESTORE_SERVER_URL'];
if (gate.available && process.env['TEST_REQUIRE_DB'] === 'true' && !server) {
  throw new Error('TEST_REQUIRE_DB=true but RESTORE_SERVER_URL (a second Postgres 17) is not set');
}

describe.skipIf(!gate.available || !tools || !server)('restore onto a fresh server', () => {
  let t: SeededTestDatabase;
  let dir: string;
  const target = `solarhr_fresh_${Date.now().toString(36)}`;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    dir = mkdtempSync(join(tmpdir(), 'solarhr-fresh-'));
  });
  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    const admin = new pg.Client({ connectionString: server });
    await admin.connect();
    await admin.query(`drop database if exists ${target}`);
    await admin.end();
    await t.drop();
  });

  it('restores with the key and the manifest, and the application role reads its rows', async () => {
    const ctx = await backupContextFor(t);
    const made = await runBackup(ctx);
    expect(made.status, made.error ?? '').toBe('ok');
    const [run] = await t.client.db.select().from(backupRuns).where(eq(backupRuns.id, made.runId));
    const file = join(dir, 'dump.shrbak');
    writeFileSync(file, (await ctx.primaryStore.get(run!.objectKey!))!);
    const manifest = JSON.parse(
      (await ctx.primaryStore.get(run!.manifestKey!))!.toString('utf8'),
    ) as BackupManifest;
    expect(manifest.ownerRole).toBeTruthy();

    const admin = new pg.Client({ connectionString: server });
    await admin.connect();
    await admin.query(`create database ${target}`);
    await admin.end();
    const url = new URL(server!);
    url.pathname = `/${target}`;
    await restoreSealedFile({
      file,
      targetUrl: url.toString(),
      keyring: ctx.keys,
      tools: ctx.tools,
      ownerRole: manifest.ownerRole,
    });

    const c = new pg.Client({ connectionString: url.toString() });
    await c.connect();
    try {
      await c.query('begin');
      await c.query('set local role solarhr_app');
      await c.query("select set_config('app.org_id', $1, true)", [t.orgId]);
      const rows = await c.query('select count(*)::int as n from roles');
      expect(rows.rows[0].n).toBeGreaterThan(0);
      await c.query("select set_config('app.org_id', $1, true)", [
        '00000000-0000-4000-8000-000000000000',
      ]);
      const none = await c.query('select count(*)::int as n from roles');
      expect(none.rows[0].n).toBe(0);
      await c.query('rollback');
    } finally {
      await c.end();
    }

    // A second restore into the now-filled database is refused.
    await expect(
      restoreSealedFile({
        file,
        targetUrl: url.toString(),
        keyring: ctx.keys,
        tools: ctx.tools,
        ownerRole: manifest.ownerRole,
      }),
    ).rejects.toThrow(/not empty/);
  });
});
