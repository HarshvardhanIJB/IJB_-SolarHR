import { randomBytes } from 'node:crypto';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import {
  createStaffWithRole,
  linkLoginToSeat,
  type StaffScope,
} from '@solarhr/module-recruitment/testing';

/*
 * Database helpers for the hiring browser tests (the e2e database only): a clean start for what
 * earlier runs created, staff with chosen roles, and moving a login onto a seat so the approval
 * resolvers find the department head.
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 }));

export async function closeHiringDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

async function target() {
  const c = database();
  return { client: c, orgId: await findOrgIdBySlug(c.db, getEnv().AUTH_ORG_SLUG) };
}

/** Logins the seed attaches to the seats the tests borrow (so they can be given back). */
const BORROWED = [
  ['POS-0001', 'director'],
  ['POS-0004', 'manager'],
] as const;

/** Removes what earlier runs created and returns borrowed seats to their seeded holders. */
export async function restoreHiringSeed(): Promise<void> {
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`delete from application_referrals`);
    await c.query(`delete from applications`);
    await c.query(`delete from opening_tracking_links where ref <> 'demoboard'`);
    await c.query(
      `delete from job_openings where slug is distinct from 'quality-engineer-ahmedabad-demo'`,
    );
    await c.query(`delete from requisitions where number not like 'REQ/DEMO/%'`);
    // Put the demo opening back as the seed made it.
    await c.query(
      `update job_openings set status = 'published', closed_at = null, close_reason = null,
              closes_on = make_date(extract(year from now() at time zone 'Asia/Kolkata')::int + 1, 12, 31),
              show_pay = false, pay_text = null
        where slug = 'quality-engineer-ahmedabad-demo'`,
    );
    await c.query(`update opening_tracking_links set active = true where ref = 'demoboard'`);
    await c.query(`update requisitions set state = 'approved' where number = 'REQ/DEMO/0001'`);
    for (const [code, key] of BORROWED) {
      await c.query(
        `update people set user_id = null
          where id in (select e.person_id from employments e join positions p on p.id = e.position_id
                        where p.code = $1 and e.end_date is null)`,
        [code],
      );
      await c.query(
        `update people set user_id = (select id from users where email = $2)
          where id in (select e.person_id from employments e join positions p on p.id = e.position_id
                        where p.code = $1 and e.end_date is null)`,
        [code, `${key}@demo.solarhr.test`],
      );
    }
    // Numbers start again, so a run's documents are numbered the same way every time.
    await c.query(
      `update number_sequences set last_value = 0 where kind in ('requisition', 'application')`,
    );
    await c.query(`delete from rate_limits where key like 'careers-%'`);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

export interface HiringStaff {
  id: string;
  name: string;
  email: string;
  password: string;
}

/** A staff login (invented person) with a known password, holding `roleKey` at `scope`. */
export async function createHiringStaff(
  name: string,
  roleKey: string,
  scope: StaffScope = 'all',
): Promise<HiringStaff> {
  const suffix = randomBytes(4).toString('hex');
  const password = `Test-pass-${suffix}-${suffix}`;
  const staff = await createStaffWithRole(await target(), { name, roleKey, scope, password });
  return { id: staff.id, name, email: staff.email, password };
}

/** The login now holds the seat for approval purposes (until the next restore). */
export async function lendSeat(userId: string, seatCode: string): Promise<void> {
  await linkLoginToSeat(await target(), userId, seatCode);
}

/** Id of a position by its code. */
export async function seatId(code: string): Promise<string> {
  const { rows } = await database().pool.query<{ id: string }>(
    `select id from positions where code = $1`,
    [code],
  );
  return rows[0]!.id;
}

/** Rows for assertions. */
export async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await database().pool.query<T>(sql, params)).rows;
}
