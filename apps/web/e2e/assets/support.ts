import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  businessDate,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { getObjectStore } from '@solarhr/core/storage';
import { createTestClient } from '@solarhr/db/testing';
import { runMovementLetters } from '@solarhr/module-movements';
import { AST_ENV_FILE, AST_IMPORT_REF, AST_KIT, AST_TAG, type AstRunEnv } from './env';

/*
 * Database helpers of the asset and movement browser tests (the e2e database only): people and seats
 * of this package's own, the worker's letter sweep run by hand, and a clean-up that removes only
 * what this package made.
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 }));

export async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await database().pool.query<T>(sql, params)).rows as T[];
}
export async function closeAstDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
export const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
export const actorById = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });
export const as = async <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(database().db, actor, work);
export const today = () => businessDate('Asia/Kolkata');

export const readEnv = (): AstRunEnv => JSON.parse(readFileSync(AST_ENV_FILE, 'utf8')) as AstRunEnv;
export function writeEnv(env: AstRunEnv): void {
  mkdirSync(dirname(AST_ENV_FILE), { recursive: true });
  writeFileSync(AST_ENV_FILE, JSON.stringify(env));
}

/** A seat in the Quality department with a person in it, linked to a login. */
export async function makePerson(input: {
  seatCode: string;
  title: string;
  fullName: string;
  userId: string;
  email: string;
  joinedOn?: string;
}): Promise<string> {
  const joined = input.joinedOn ?? '2024-04-01';
  const org = await orgId();
  await query(
    `insert into positions (org_id, code) values ($1, $2) on conflict (org_id, code) do nothing`,
    [org, input.seatCode],
  );
  await query(
    `insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id)
     select $1, p.id, '2020-04-01', 'active', $3, d.id, g.id,
            (select id from legal_entities where org_id = $1 and code = 'DHE')
       from positions p, departments d, grades g
      where p.org_id = $1 and p.code = $2 and d.org_id = $1 and d.name = 'Quality' and g.org_id = $1 and g.code = 'L6'
        and not exists (select 1 from position_versions x where x.position_id = p.id)`,
    [org, input.seatCode, input.title],
  );
  const [person] = await query<{ id: string }>(
    `insert into people (org_id, full_name, work_email, user_id, import_ref)
     values ($1, $2, $3, $4, $5) returning id`,
    [org, input.fullName, input.email, input.userId, `${AST_IMPORT_REF}${input.seatCode}`],
  );
  await query(
    `insert into employments (org_id, person_id, position_id, start_date, source)
     select $1, $2, p.id, $4::date, 'ast-e2e' from positions p where p.org_id = $1 and p.code = $3`,
    [org, person!.id, input.seatCode, joined],
  );
  await query(
    `insert into employment_details (org_id, employment_id, employee_code, date_of_joining)
     select $1, e.id, $3, $4::date from employments e where e.person_id = $2`,
    [org, person!.id, input.seatCode, joined],
  );
  await query(
    `insert into person_addresses (org_id, person_id, kind, line1, city, state_code, pincode, effective_from)
     values ($1, $2, 'current', '7 Old Demo Lane', 'Pune', 'MH', '411001', '2024-04-01')`,
    [org, person!.id],
  );
  return person!.id;
}

/** What the worker does after a move takes effect: the letters, with a real browser and storage. */
export async function makeLetters(): Promise<{ ready: number; failed: number }> {
  const renderer = createChromiumPdfRenderer();
  try {
    return await runMovementLetters(database().db, { renderer, store: getObjectStore() });
  } finally {
    await renderer.close();
  }
}

/**
 * Removes what earlier runs of this package made, and only that. Approval requests it opened are
 * closed (the trail is never deleted). History guards are switched off for this clean-up only.
 */
export async function restoreAstData(): Promise<void> {
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    const ids = async (sql: string, params: unknown[]) =>
      (await c.query<{ id: string }>(sql, params)).rows.map((r) => r.id);
    const run = (sql: string, params: unknown[]) => c.query(sql, params);
    const people = await ids(`select id from people where import_ref like $1`, [
      `${AST_IMPORT_REF}%`,
    ]);
    const assets = await ids(`select id from assets where tag like $1`, [`${AST_TAG}%`]);
    const handovers = await ids(`select id from asset_handovers where person_id = any($1)`, [
      people,
    ]);
    const clearances = await ids(`select id from asset_clearances where person_id = any($1)`, [
      people,
    ]);
    const requests = await ids(
      `select id from approval_requests where entity_id in (
         select id from asset_clearances where person_id = any($1)
         union select id from asset_write_offs where asset_id = any($2)
         union select id from movements where person_id = any($1)
         union select id from person_change_requests where person_id = any($1)
         union select sealed_record_id from person_change_requests where person_id = any($1) and sealed_record_id is not null)`,
      [people, assets],
    );
    await run(
      `update approval_request_steps set status = 'cancelled' where request_id = any($1) and status in ('active','waiting')`,
      [requests],
    );
    await run(
      `update approval_assignments set status = 'superseded' where request_id = any($1) and status = 'pending'`,
      [requests],
    );
    await run(
      `update approval_requests set status = 'withdrawn' where id = any($1) and status in ('pending','sent_back')`,
      [requests],
    );
    await run(`delete from asset_clearance_lines where clearance_id = any($1)`, [clearances]);
    await run(`delete from asset_clearances where id = any($1)`, [clearances]);
    await run(`delete from asset_reports where person_id = any($1)`, [people]);
    await run(`delete from asset_holdings where handover_id = any($1)`, [handovers]);
    await run(`delete from asset_handovers where id = any($1)`, [handovers]);
    await run(`delete from asset_events where asset_id = any($1)`, [assets]);
    await run(`delete from asset_write_offs where asset_id = any($1)`, [assets]);
    await run(`delete from assets where id = any($1)`, [assets]);
    await run(
      `delete from asset_kit_items where kit_id in (select id from asset_kits where name = $1)`,
      [AST_KIT],
    );
    await run(`delete from asset_kits where name = $1`, [AST_KIT]);
    await run(`delete from movement_pay_markers where person_id = any($1)`, [people]);
    await run(`delete from movement_letters where person_id = any($1)`, [people]);
    await run(`delete from movements where person_id = any($1)`, [people]);
    // The position changes a move recorded for this package's own seats.
    await run(
      `delete from position_change_requests where position_id in (select id from positions where code like 'AST-%')`,
      [],
    );
    await run(`delete from person_change_requests where person_id = any($1)`, [people]);
    await run(`delete from person_celebration_preferences where person_id = any($1)`, [people]);
    await run(`delete from person_addresses where person_id = any($1)`, [people]);
    await run(`delete from person_details where person_id = any($1)`, [people]);
    await run(
      `delete from employment_details where employment_id in (select id from employments where person_id = any($1))`,
      [people],
    );
    await run(`delete from employments where person_id = any($1)`, [people]);
    await run(`delete from people where id = any($1)`, [people]);
    await run(
      `delete from position_versions where position_id in (select id from positions where code like 'AST-%')`,
      [],
    );
    await run(`delete from positions where code like 'AST-%'`, []);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}
