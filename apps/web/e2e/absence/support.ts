import { businessDate, findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { getObjectStore } from '@solarhr/core/storage';
import { createTestClient } from '@solarhr/db/testing';
import { runAbsenceNotices } from '@solarhr/module-offboarding';
import { ABSENCE_IMPORT_REF, ABSENCE_PEOPLE, ABSENCE_SEAT, LAST_ATTENDED_AGO } from './env';

/*
 * Database helpers of the absence browser test (the e2e database only): one person on a seat of
 * their own with day records that stop, the worker's notice step run by hand, and a clean-up that
 * removes only what this package made.
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 }));

async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await database().pool.query<T>(sql, params)).rows as T[];
}
export async function closeAbsenceDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

export const today = () => businessDate('Asia/Kolkata');
export const daysAgo = (days: number) =>
  new Date(Date.parse(`${today()}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** A seat in the Quality department with the person in it, attending until some days ago. */
export async function makeAbsentPerson(userId: string): Promise<void> {
  const org = await findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
  await query(
    `insert into positions (org_id, code) values ($1, $2) on conflict (org_id, code) do nothing`,
    [org, ABSENCE_SEAT],
  );
  await query(
    `insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id)
     select $1, p.id, '2020-04-01', 'active', 'Quality Engineer', d.id, g.id,
            (select id from legal_entities where org_id = $1 and code = 'DHE')
       from positions p, departments d, grades g
      where p.org_id = $1 and p.code = $2 and d.org_id = $1 and d.name = 'Quality' and g.org_id = $1 and g.code = 'L6'
        and not exists (select 1 from position_versions x where x.position_id = p.id)`,
    [org, ABSENCE_SEAT],
  );
  const [person] = await query<{ id: string }>(
    `insert into people (org_id, full_name, work_email, user_id, import_ref)
     values ($1, $2, 'arvind.absence@demo.solarhr.test', $3, $4) returning id`,
    [org, ABSENCE_PEOPLE.person, userId, `${ABSENCE_IMPORT_REF}${ABSENCE_SEAT}`],
  );
  await query(
    `insert into employments (org_id, person_id, position_id, start_date, source)
     select $1, $2, p.id, '2024-04-01', 'absence-e2e' from positions p where p.org_id = $1 and p.code = $3`,
    [org, person!.id, ABSENCE_SEAT],
  );
  for (let ago = 20; ago >= 1; ago -= 1) {
    const date = daysAgo(ago);
    const sunday = new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
    const attended = ago >= LAST_ATTENDED_AGO;
    // The last day attended is a day attended, whichever weekday it is.
    const off = sunday && ago !== LAST_ATTENDED_AGO;
    await query(
      `insert into attendance_daily_records (org_id, person_id, work_date, status, day_type, input_hash)
       values ($1, $2, $3, $4, $5, 'absence-e2e')`,
      [
        org,
        person!.id,
        date,
        off ? 'weekly_off' : attended ? 'present' : 'absent',
        off ? 'weekly_off' : 'working',
      ],
    );
  }
}

/** What the worker does after a notice is prepared: its letter, with a real browser and storage. */
export async function makeNotices(): Promise<{ ready: number; failed: number }> {
  const renderer = createChromiumPdfRenderer();
  try {
    return await runAbsenceNotices(database().db, { renderer, store: getObjectStore() });
  } finally {
    await renderer.close();
  }
}

/** Removes what earlier runs of this package made, and only that (guards off for this only). */
export async function restoreAbsenceData(): Promise<void> {
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    const ids = async (sql: string, params: unknown[]) =>
      (await c.query<{ id: string }>(sql, params)).rows.map((r) => r.id);
    const run = (sql: string, params: unknown[]) => c.query(sql, params);
    const people = await ids(`select id from people where import_ref like $1`, [
      `${ABSENCE_IMPORT_REF}%`,
    ]);
    const cases = await ids(`select id from absence_cases where person_id = any($1)`, [people]);
    await run(`delete from absence_events where case_id = any($1)`, [cases]);
    await run(`delete from absence_pay_choices where case_id = any($1)`, [cases]);
    await run(`delete from absence_replies where case_id = any($1)`, [cases]);
    await run(`delete from absence_deliveries where case_id = any($1)`, [cases]);
    await run(`delete from absence_dispatches where case_id = any($1)`, [cases]);
    await run(`delete from absence_notices where case_id = any($1)`, [cases]);
    await run(`delete from absence_cases where id = any($1)`, [cases]);
    await run(`delete from attendance_daily_records where person_id = any($1)`, [people]);
    await run(`delete from employments where person_id = any($1)`, [people]);
    await run(`delete from people where id = any($1)`, [people]);
    await run(
      `delete from position_versions where position_id in (select id from positions where code like 'ABS-%')`,
      [],
    );
    await run(`delete from positions where code like 'ABS-%'`, []);
    await run(
      `update users set status = 'disabled' where name = any($1) and email like 'org-e2e-%'`,
      [Object.values(ABSENCE_PEOPLE)],
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}
