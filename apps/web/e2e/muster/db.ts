import { findOrgIdBySlug, getEnv, systemActor, withScope } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { recomputeDays } from '@solarhr/module-attendance';
import { addDays, zonedMs } from '@solarhr/module-attendance/client';
import { runAccrual } from '@solarhr/module-leave';

/*
 * Database access for the muster browser tests only (the e2e database, never production). The demo
 * seed gives people, shifts, the late rule, leave types and the attendance cycles; this adds one
 * person's late arrivals last month and their casual leave, and removes what the tests made.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export async function closeMusterDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

const orgId = async () => (await findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG))!;

export interface Ids {
  personId: string;
  personName: string;
  /** Two more with the same late days, for "Confirm all". */
  others: string[];
  /** Last month, `YYYY-MM`, where the late arrivals are. */
  month: string;
  entityName: string;
}

function lastMonth(): string {
  const now = new Date(Date.now() + 5.5 * 3_600_000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 7);
}

/** Five weekdays of the month, each an arrival well after the shift start. */
function lateDays(month: string): string[] {
  const days: string[] = [];
  for (let date = `${month}-01`; days.length < 5; date = addDays(date, 1)) {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday >= 1 && weekday <= 5) days.push(date);
  }
  return days;
}

export async function prepare(): Promise<Ids> {
  const { db, pool } = database();
  const org = await orgId();
  const month = lastMonth();
  const found = await pool.query<{ id: string; name: string; entity: string }>(
    `select p.id, p.full_name as name, l.legal_name as entity
       from people p
       join employments e on e.person_id = p.id and e.end_date is null and e.start_date < $2::date
       join position_versions v on v.position_id = e.position_id and v.effective_to is null
       join legal_entities l on l.id = v.legal_entity_id
      where p.org_id = $1 and p.user_id is null
      order by l.code, p.full_name limit 3`,
    [org, `${month}-01`],
  );
  const [person, ...others] = found.rows as [
    (typeof found.rows)[number],
    ...(typeof found.rows)[number][],
  ];
  for (const late of [person, ...others])
    for (const date of lateDays(month)) {
      for (const [direction, time] of [
        ['in', '10:30'],
        ['out', '18:40'],
      ] as const) {
        await pool.query(
          `insert into attendance_punches (org_id, person_id, punched_at, direction, kind, source, idempotency_key)
         values ($1, $2, $3, $4, 'office', 'web', $5) on conflict do nothing`,
          [
            org,
            late.id,
            new Date(zonedMs(date, time, 'Asia/Kolkata')),
            direction,
            `e2e-muster:${late.id}:${date}:${direction}`,
          ],
        );
      }
    }
  await withScope(db, systemActor(org), async (s) => {
    const end = addDays(`${month}-01`, 31);
    const personIds = [person, ...others].map((x) => x.id);
    await recomputeDays(s, { personIds, from: `${month}-01`, to: end });
    await runAccrual(s, { from: `${month.slice(0, 4)}-01-01`, to: end, personIds });
  });
  return {
    personId: person.id,
    personName: person.name,
    others: others.map((x) => x.name),
    month,
    entityName: person.entity,
  };
}

/** Removes what the setup and the tests made (the owner may switch the guards off for this). */
export async function cleanUp(): Promise<void> {
  const { pool } = database();
  const org = await orgId();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    for (const table of [
      'attendance_late_decisions',
      'attendance_code_sets',
      'statutory_muster_notes',
      'statutory_muster_files',
      'statutory_muster_layouts',
    ])
      await c.query(`delete from ${table} where org_id = $1`, [org]);
    const debits = `select id from leave_adjustments where org_id = $1 and reason like 'Late arrivals:%'`;
    const requests = `select id from approval_requests where entity_id in (${debits})`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps'])
      await c.query(`delete from ${table} where request_id in (${requests})`, [org]);
    await c.query(`delete from approval_requests where entity_id in (${debits})`, [org]);
    await c.query(`delete from leave_adjustments where id in (${debits})`, [org]);
    await c.query(
      `delete from attendance_daily_records where person_id in
         (select person_id from attendance_punches where idempotency_key like 'e2e-muster:%')`,
    );
    await c.query(`delete from attendance_punches where idempotency_key like 'e2e-muster:%'`);
    await c.query(
      `delete from role_assignments where org_id = $1 and user_id in
         (select id from users where org_id = $1 and name like '% Demo-Muster')`,
      [org],
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}
