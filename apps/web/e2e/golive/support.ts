import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { MARK, SUFFIX } from './env';

/*
 * Database access for the migration browser tests only (the e2e database, never production). The
 * backup screen shows what the nightly job recorded, and the job needs PostgreSQL tools the browser
 * test server does not have, so the story inserts two marked rows (a good backup and a passed restore
 * test, with their checks) and removes them again.
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 }));
export async function closeGoLiveDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

/** Permissions and workflows of the packages the screens read (other groups can reset the rules). Idempotent. */
export function restoreSeeds(): void {
  for (const pkg of [
    '@solarhr/module-compensation',
    '@solarhr/module-leave',
    '@solarhr/module-backup',
    '@solarhr/module-go-live',
  ]) {
    try {
      execFileSync('pnpm', ['--filter', pkg, 'seed'], {
        cwd: join(import.meta.dirname, '../../../..'),
        env: { ...process.env },
        stdio: 'pipe',
        timeout: 120_000,
      });
    } catch (error) {
      throw new Error(`Could not restore the seeds of ${pkg}`, { cause: error });
    }
  }
}

export async function removeGoLiveData(): Promise<void> {
  const { pool } = database();
  const org = await orgId();
  await pool.query(
    `delete from backup_runs where org_id = $1 and (manifest->>'e2e' = $2 or error = $2 or tested_run_id in (select id from backup_runs where manifest->>'e2e' = $2))`,
    [org, MARK],
  );
  await pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (select id from users where org_id = $1 and name like $2)`,
    [org, `%${SUFFIX}`],
  );
  await pool.query(`update users set status = 'disabled' where org_id = $1 and name like $2`, [
    org,
    `%${SUFFIX}`,
  ]);
}

/** A good backup three hours old and a restore test of it that passed every check. */
export async function insertBackupHistory(): Promise<void> {
  const { pool } = database();
  const org = await orgId();
  const [backup] = (
    await pool.query(
      `insert into backup_runs (org_id, kind, status, started_at, finished_at, object_key, manifest_key, size_bytes,
         checksum, key_fingerprint, migration_level, manifest, second_copy)
       values ($1, 'backup', 'ok', now() - interval '3 hours', now() - interval '3 hours', 'backups/e2e/dump.shrbak',
         'backups/e2e/manifest.json', 5242880, 'e2e', 'e2e00000', 41, $2::jsonb, false)
       returning id`,
      [org, JSON.stringify({ e2e: MARK })],
    )
  ).rows as { id: string }[];
  const checks = [
    ['migration_level', 'ok'],
    ['tables', 'ok'],
    ['row_counts', 'ok'],
    ['field_decrypt', 'ok'],
    ['audit_trail', 'ok'],
  ].map(([name, status]) => ({ name, status, detail: `${name} fine` }));
  await pool.query(
    `insert into backup_runs (org_id, kind, status, started_at, finished_at, tested_run_id, checks)
     values ($1, 'restore_test', 'ok', now() - interval '2 hours', now() - interval '2 hours', $2, $3::jsonb)`,
    [org, backup!.id, JSON.stringify(checks)],
  );
}
