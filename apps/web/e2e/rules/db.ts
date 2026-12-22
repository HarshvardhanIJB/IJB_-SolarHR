import { createTestClient } from '@solarhr/db/testing';
import { getEnv } from '@solarhr/core';
import { STATUTORY_VERSIONS } from '@solarhr/rules/packs';
import { readFileSync } from 'node:fs';
import { FIXTURES_FILE, type Fixtures } from './env';

/*
 * Database access for the rules browser tests only (the e2e database, never production):
 * restores the seeded rules before a run, and looks up ids of seeded versions.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export async function closeRulesDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

export function fixtures(): Fixtures {
  return JSON.parse(readFileSync(FIXTURES_FILE, 'utf8')) as Fixtures;
}

/** Puts the statutory seed back as loaded: tests' versions, requests and pins removed, nothing verified. */
export async function resetRulesData(): Promise<void> {
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    // Staff that earlier runs created still hold the HR role: every approval would list all of them
    // as approvers, and a panel that tall pushes the Approve button out of reach. End their roles.
    await c.query(
      `update role_assignments set effective_to = current_date - 1
        where effective_to is null and user_id in (
          select id from users where email like 'org-e2e-%' and created_at < now() - interval '30 minutes')`,
    );
    for (const table of ['rule_versions', 'rule_field_provenance', 'rule_pins', 'approval_actions'])
      await c.query(`alter table ${table} disable trigger user`);
    const requests = `select id from approval_requests where entity_type = 'rules.version'`;
    await c.query(`delete from approval_actions where request_id in (${requests})`);
    await c.query(
      `delete from approval_assignments where request_step_id in (select id from approval_request_steps where request_id in (${requests}))`,
    );
    await c.query(`delete from approval_request_steps where request_id in (${requests})`);
    await c.query(`delete from approval_requests where entity_type = 'rules.version'`);
    await c.query(`delete from rule_pins`);
    await c.query(
      `delete from rule_field_provenance where version_id in (select id from rule_versions where origin <> 'seed')`,
    );
    await c.query(`delete from rule_versions where origin <> 'seed'`);
    await c.query(
      `update rule_versions set verified = false, status = 'approved', retired_at = null, effective_to = null, submission = 'none'`,
    );
    for (const v of STATUTORY_VERSIONS.filter((x) => x.effectiveTo)) {
      await c.query(`update rule_versions set effective_to = $1 where version_key = $2`, [
        v.effectiveTo,
        v.id,
      ]);
    }
    await c.query(
      `update rule_field_provenance set verification = 'unverified', verified_by = null, verified_at = null, verification_note = null`,
    );
    await c.query(`update rule_revisions set revision = revision + 1, updated_at = now()`);
    for (const table of ['rule_versions', 'rule_field_provenance', 'rule_pins', 'approval_actions'])
      await c.query(`alter table ${table} enable trigger user`);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/** Row ids of the seeded versions the screens open. */
export async function seededVersionIds(keys: string[]): Promise<Record<string, string>> {
  const { rows } = await database().pool.query<{ id: string; version_key: string }>(
    `select id, version_key from rule_versions where version_key = any($1)`,
    [keys],
  );
  return Object.fromEntries(rows.map((r) => [r.version_key, r.id]));
}
