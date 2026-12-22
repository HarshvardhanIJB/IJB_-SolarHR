import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { getEnv } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';

/*
 * Database access for the compensation browser tests only (the e2e database, never production): a
 * reset of everything compensation created back to the demo seed, a few lookups, and the audit
 * rows the flow checks. The reset deletes the module's rows and the approvals that belong to
 * them, then re-runs the idempotent demo seed through the real services.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export async function closeCompDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

export async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
) {
  const { rows } = await database().pool.query<T>(sql, params);
  return rows;
}

export async function resetCompensationData(): Promise<void> {
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    // The owner role may switch triggers and foreign keys off for this transaction only.
    await c.query('set local session_replication_role = replica');
    const mine = `entity_type like 'compensation.%'`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(
        `delete from ${table} where request_id in (select id from approval_requests where ${mine})`,
      );
    }
    await c.query(`delete from approval_requests where ${mine}`);
    for (const table of [
      // WP-38: revisions, increment proposals and cycles point at pay assignments.
      'increment_items',
      'increment_cycles',
      'pay_revisions',
      'pay_assignments',
      'contribution_settings',
      'allowance_exceptions',
      'grade_structure_maps',
      'salary_structure_versions',
      'salary_structures',
      'salary_components',
    ]) {
      await c.query(`delete from ${table}`);
    }
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  execFileSync('pnpm', ['--filter', '@solarhr/module-compensation', 'seed'], {
    cwd: join(import.meta.dirname, '../../../..'),
    env: { ...process.env },
    stdio: 'pipe',
  });
}

/**
 * The screens picture the record of the person in this seat, with "Emergency contact" among what is
 * missing (the demo seed gives them none). The people tests import one for the same person, so it is
 * removed here: the pictures then do not depend on which of the two packages ran first.
 */
export async function removeEmergencyContacts(seatCode: string): Promise<void> {
  await query(`delete from emergency_contacts where person_id = $1`, [
    await personIdBySeat(seatCode),
  ]);
}

/** Links a login to the invented person who holds a seat (so "self" and "team" resolve for them). */
export async function linkLoginToSeat(userId: string, seatCode: string): Promise<void> {
  await query(
    `update people set user_id = $1 where id = (
       select e.person_id from employments e join positions p on p.id = e.position_id where p.code = $2)`,
    [userId, seatCode],
  );
}

export async function personIdBySeat(seatCode: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `select e.person_id as id from employments e join positions p on p.id = e.position_id where p.code = $1`,
    [seatCode],
  );
  return rows[0]!.id;
}

export async function employmentIdBySeat(seatCode: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `select e.id from employments e join positions p on p.id = e.position_id where p.code = $1`,
    [seatCode],
  );
  return rows[0]!.id;
}

export async function structureIdByCode(code: string): Promise<string> {
  const rows = await query<{ id: string }>(`select id from salary_structures where code = $1`, [
    code,
  ]);
  return rows[0]!.id;
}

export async function draftVersionIdOf(code: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `select v.id from salary_structure_versions v join salary_structures s on s.id = v.structure_id
      where s.code = $1 and v.status = 'draft' order by v.version_no desc limit 1`,
    [code],
  );
  return rows[0]!.id;
}

/** The organisation's date, worked out from its own time zone (what the server hands the screens). */
export async function orgTodayFromDb(): Promise<string> {
  const rows = await query<{ timezone: string }>(`select timezone from orgs limit 1`);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: rows[0]!.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
