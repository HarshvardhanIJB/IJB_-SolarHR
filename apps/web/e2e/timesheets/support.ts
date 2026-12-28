import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { sql } from '@solarhr/db/orm';
import { createTeamFixture, removeTeamFixture } from '@solarhr/module-period-close/testing';
import { PREFIX } from './env';

/*
 * Database access for the timesheet browser tests only (the e2e database, never production).
 * Everything made here sits under a prefix of its own (the legal entity, its seats and people), so
 * removing it touches nothing of another package's.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeSheetDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

/** The team, with logins linked and the two technicians asked for timesheets. */
export async function createSheetTeam(users: { lead: string; asha: string; bala: string }) {
  const org = await orgId();
  const fx = await createTeamFixture(database().db, org, { prefix: PREFIX });
  for (const key of ['lead', 'asha', 'bala'] as const) {
    await database().pool.query('update people set user_id = $1 where id = $2', [
      users[key],
      fx.persons[key],
    ]);
  }
  for (const key of ['asha', 'bala'] as const) {
    await database().pool.query(
      `insert into timesheet_fillers (org_id, kind, target_id) values ($1, 'position', $2)`,
      [org, fx.seats[key]],
    );
  }
  return fx.names;
}

/** Removes the weeks, their approvals and the team (as the table owner, with triggers off). */
export async function removeSheetData(): Promise<void> {
  const org = await orgId();
  await database().db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    const seats = sql`(select id from positions where org_id = ${org} and code like ${PREFIX + '-%'})`;
    const mine = sql`(select e.person_id from employments e where e.position_id in ${seats})`;
    const versions = sql`(select id from timesheet_versions where person_id in ${mine})`;
    const requests = sql`(select id from approval_requests where entity_id in ${versions})`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await tx.execute(sql`delete from ${sql.raw(table)} where request_id in ${requests}`);
    }
    for (const table of ['timesheet_entries', 'timesheet_breaks', 'timesheet_reminders']) {
      await tx.execute(sql`delete from ${sql.raw(table)} where person_id in ${mine}`);
    }
    await tx.execute(sql`delete from approval_requests where entity_id in ${versions}`);
    await tx.execute(sql`delete from timesheet_versions where person_id in ${mine}`);
    await tx.execute(sql`delete from timesheet_weeks where person_id in ${mine}`);
    await tx.execute(sql`delete from timesheet_fillers where target_id in ${seats}`);
  });
  await removeTeamFixture(database().db, org, PREFIX);
}
