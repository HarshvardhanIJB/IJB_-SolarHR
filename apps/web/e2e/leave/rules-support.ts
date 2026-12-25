import { findOrgIdBySlug, getEnv, systemActor, withScope } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { saveLeaveType, type TypeRules } from '@solarhr/module-leave';

/*
 * Database access for the company-rules browser checks: each run makes a leave type of its own
 * (code `LVR…`, name `E2E rules …`), so the rules it sets touch no other package, and removes it with
 * everything that came of it.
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

const orgId = async () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

export const typeCode = (tag: string) => `LVR${tag}`;
export const typeName = (tag: string) => `E2E rules leave ${tag}`;

export async function removeRulesType(tag: string): Promise<void> {
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const types = `select id from leave_types where code = '${typeCode(tag)}'`;
    const runs = `select run_id from leave_year_end_lines where leave_type_id in (${types})`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(
        `delete from ${table} where request_id in (select id from approval_requests where entity_id in (${runs}))`,
      );
    }
    await c.query(`delete from approval_requests where entity_id in (${runs})`);
    await c.query(`delete from leave_year_end_runs where id in (${runs})`);
    for (const table of [
      'leave_year_end_lines',
      'leave_ledger_entries',
      'leave_requests',
      'leave_type_versions',
    ]) {
      await c.query(`delete from ${table} where leave_type_id in (${types})`);
    }
    await c.query(`delete from leave_types where code = '${typeCode(tag)}'`);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/**
 * A type with the given rules, in force from early 2026: a change made on screen is dated with the
 * organisation's own today, which has to fall after this.
 */
export async function createRulesType(tag: string, rules: TypeRules): Promise<string> {
  const org = await orgId();
  const made = await withScope(database().db, systemActor(org), (s) =>
    saveLeaveType(s, {
      code: typeCode(tag),
      name: typeName(tag),
      category: 'custom',
      effectiveFrom: '2026-01-01',
      paid: true,
      halfDaysAllowed: false,
      documentAfterDays: null,
      accrues: false,
      eligibleGender: null,
      eligibleEmploymentTypes: [],
      rules,
    }),
  );
  return made.id;
}

/** Makes a login that name a person record, for one check; the returned call puts it back. */
export async function linkLogin(name: string, personId: string): Promise<() => Promise<void>> {
  const org = await orgId();
  const { pool } = database();
  const before = await pool.query<{ user_id: string | null }>(
    `select user_id from people where id = $1`,
    [personId],
  );
  await pool.query(
    `update people set user_id = (select id from users where org_id = $1 and name = $2) where id = $3`,
    [org, name, personId],
  );
  return async () => {
    await database().pool.query(`update people set user_id = $1 where id = $2`, [
      before.rows[0]!.user_id,
      personId,
    ]);
  };
}

/** Days left at the end of 2029, for the year end to decide about. */
export async function creditDays(typeId: string, personId: string, milli: number): Promise<void> {
  const org = await orgId();
  await database().pool.query(
    `insert into leave_ledger_entries (org_id, person_id, leave_type_id, kind, milli_days, effective_on, source_type, idempotency_key)
     values ($1, $2, $3, 'adjustment', $4, '2029-06-01', 'adjustment', $5)`,
    [org, personId, typeId, milli, `e2e-rules:${typeId}:${personId}`],
  );
}
