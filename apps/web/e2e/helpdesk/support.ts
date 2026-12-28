import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { MATTER_FILE, SUFFIX } from './env';

/*
 * Database access for the help desk browser tests only (the e2e database, never production). Everything
 * this package creates is found again by the suffix of its invented names, so removing it never touches
 * another package's rows. The confidential tables are append-only for the application, so removal runs
 * as the owner with triggers off, inside one transaction.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeHelpDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}

export interface Matter {
  id: string;
  reference: string;
}
export const readMatter = (): Matter => JSON.parse(readFileSync(MATTER_FILE, 'utf8')) as Matter;

export async function removeHelpData(): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const params = [org, `% ${SUFFIX}`];
    const people = `select id from users where org_id = $1 and name like $2`;
    const found = await c.query<{ case_id: string }>(
      `select case_id from case_parties where org_id = $1 and role = 'complainant' and user_id in (${people})`,
      params,
    );
    const matters = found.rows.map((r) => r.case_id);
    for (const table of [
      'case_attachments',
      'case_entries',
      'case_conflicts',
      'case_access_grants',
      'case_state',
      'case_parties',
    ]) {
      await c.query(`delete from ${table} where case_id = any($1::uuid[])`, [matters]);
    }
    await c.query(`delete from confidential_cases where id = any($1::uuid[])`, [matters]);
    const changes = `select id from committee_changes where org_id = $1 and (user_id in (${people}) or proposed_by in (${people}))`;
    const requests = `select id from approval_requests where org_id = $1 and entity_type = 'helpdesk.committee_change' and entity_id in (${changes})`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(`delete from ${table} where request_id in (${requests})`, params);
    }
    await c.query(`delete from approval_requests where id in (${requests})`, params);
    await c.query(
      `delete from committee_members where org_id = $1 and user_id in (${people})`,
      params,
    );
    // The guards the memberships made (the trigger does not run with triggers off).
    await c.query(
      `delete from account_guards where org_id = $1 and source = 'helpdesk.committee' and user_id in (${people})`,
      params,
    );
    await c.query(`delete from committee_changes where id in (${changes})`, params);
    // Whoever the demo seed seated on the Internal Committee (one presiding member only): the tests
    // seat their own, so they start from an empty committee whatever the seed did.
    const seeded = `select id from committee_changes where org_id = $1 and reason = 'Demo committee' and committee_id in (select id from committees where org_id = $1 and kind = 'posh')`;
    await c.query(
      `delete from account_guards a using committee_members m where m.change_id in (${seeded}) and a.user_id = m.user_id and a.source = 'helpdesk.committee' and a.source_ref = m.committee_id::text`,
      [org],
    );
    await c.query(`delete from committee_members where change_id in (${seeded})`, [org]);
    await c.query(`delete from committee_changes where id in (${seeded})`, [org]);
    const cases = `select id from helpdesk_cases where org_id = $1 and requester_user_id in (${people})`;
    await c.query(`delete from helpdesk_messages where case_id in (${cases})`, params);
    await c.query(`delete from helpdesk_cases where id in (${cases})`, params);
    await c.query(`delete from helpdesk_faq where org_id = $1 and title like $2`, [
      org,
      `%${SUFFIX}`,
    ]);
    await c.query(`delete from notification_deliveries where user_id in (${people})`, params);
    await c.query(`delete from notifications where user_id in (${people})`, params);
    await c.query(
      `delete from role_assignments where org_id = $1 and user_id in (${people})`,
      params,
    );
    await c.query(
      `update users set status = 'disabled' where org_id = $1 and name like $2`,
      params,
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/** Puts the story's three committee members on the Internal Committee, the way a real change would be recorded. */
export async function seatCommittee(input: {
  proposedBy: string;
  decidedBy: string;
  members: { userId: string; role: 'presiding' | 'member' | 'external' }[];
}): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  const [committee] = (
    await pool.query<{ id: string }>(
      `select id from committees where org_id = $1 and kind = 'posh'`,
      [org],
    )
  ).rows;
  if (!committee) throw new Error('The Internal Committee is not seeded: run the helpdesk seed.');
  for (const m of input.members) {
    // Proposed in one user's name, decided in another's: the database accepts nothing else.
    const c = await pool.connect();
    try {
      await c.query('begin');
      const changeId = randomUUID();
      await c.query(`select set_config('app.user_id', $1, true)`, [input.proposedBy]);
      await c.query(
        `insert into committee_changes (id, org_id, committee_id, kind, user_id, member_role, reason, proposed_by)
         values ($1, $2, $3, 'add', $4, $5, 'Browser test committee', $6)`,
        [changeId, org, committee.id, m.userId, m.role, input.proposedBy],
      );
      await c.query(`select set_config('app.user_id', $1, true)`, [input.decidedBy]);
      await c.query(
        `update committee_changes set status = 'approved', decided_by = $2, decided_at = now() where id = $1`,
        [changeId, input.decidedBy],
      );
      await c.query(
        `insert into committee_members (org_id, committee_id, user_id, role, change_id) values ($1, $2, $3, $4, $5)`,
        [org, committee.id, m.userId, m.role, changeId],
      );
      await c.query('commit');
    } catch (error) {
      await c.query('rollback');
      throw error;
    } finally {
      c.release();
    }
  }
}
