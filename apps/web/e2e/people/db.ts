import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { getEnv } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';

/*
 * Database access for the employee-records browser tests only (the e2e database, never
 * production): a reset of every people record to the demo seed, and the link between a throw-away
 * login and an invented person. The reset deletes the module's rows and the approvals and
 * documents that belong to them, then re-runs the idempotent demo seed.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export async function closePeopleDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

export async function resetPeopleData(): Promise<void> {
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    // The owner role may switch triggers and foreign keys off for this transaction only.
    await c.query('set local session_replication_role = replica');
    const people = `entity_type like 'people.%'`;
    await c.query(
      `delete from approval_actions where request_id in (select id from approval_requests where ${people})`,
    );
    await c.query(
      `delete from approval_assignments where request_id in (select id from approval_requests where ${people})`,
    );
    await c.query(
      `delete from approval_request_steps where request_id in (select id from approval_requests where ${people})`,
    );
    await c.query(`delete from approval_requests where ${people}`);
    for (const table of [
      'person_identifiers',
      'person_bank_accounts',
      'person_nominees',
      'family_members',
      'emergency_contacts',
      'education_records',
      'prior_experiences',
      'person_addresses',
      'person_details',
      'employment_details',
    ]) {
      await c.query(`delete from ${table}`);
    }
    const docs = `select id from documents where owner_entity_type = 'people.person'`;
    await c.query(`delete from document_reminders where document_id in (${docs})`);
    await c.query(`delete from document_versions where document_id in (${docs})`);
    await c.query(`delete from documents where owner_entity_type = 'people.person'`);
    await c.query(`delete from document_upload_intents where owner_entity_type = 'people.person'`);
    await c.query(
      `delete from document_consents where document_type_id in (select id from document_types where key = 'identity_proof')`,
    );
    await c.query(`delete from number_sequences where kind = 'employee_code'`);
    await c.query(`update people set phone = null where phone like '+9190000%'`);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  // Restores the invented profile data (every insert of the seed skips rows that exist).
  execFileSync('pnpm', ['--filter', '@solarhr/core', 'seed'], {
    cwd: join(import.meta.dirname, '../../../..'),
    env: { ...process.env },
    stdio: 'pipe',
  });
}

/** Links a login to the invented person who holds a seat (so "self" and "team" resolve for them). */
export async function linkLoginToSeat(userId: string, seatCode: string): Promise<void> {
  const { pool } = database();
  await pool.query(
    `update people set user_id = $1 where id = (
       select e.person_id from employments e join positions p on p.id = e.position_id where p.code = $2)`,
    [userId, seatCode],
  );
}

/** Id of the invented person who holds a seat. */
export async function personIdBySeat(seatCode: string): Promise<string> {
  const { rows } = await database().pool.query<{ id: string }>(
    `select e.person_id as id from employments e join positions p on p.id = e.position_id where p.code = $1`,
    [seatCode],
  );
  return rows[0]!.id;
}
