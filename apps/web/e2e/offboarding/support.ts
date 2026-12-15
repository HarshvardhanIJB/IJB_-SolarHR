import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { createDb } from '@solarhr/db';
import { runExitLetters, runOffboardingDaily } from '@solarhr/module-offboarding';
import { ATTENDANCE_CLOCK_FILE } from '../attendance/env';
import { EXPENSES_CLOCK_FILE } from '../expenses/env';
import { CLOSE_CLOCK_FILE } from '../period-close/env';
import { LEAVE_CLOCK_FILE } from '../leave/env';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';
import {
  OFF_ENV_FILE,
  OFF_IMPORT_REF,
  OFF_CLOCKS_SAVED,
  addDays,
  OFF_PEOPLE,
  type OffRunEnv,
} from './env';

/*
 * Database helpers of the offboarding browser tests (the e2e database only): people and seats of this
 * package's own, the worker's sweeps run by hand, "time passing" for the story's fresh resignation,
 * and a clean-up that removes only what this package made.
 */

let client: ReturnType<typeof createDb> | undefined;
const database = () => (client ??= createDb(getEnv().DATABASE_URL, { max: 3 }));

export async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await database().pool.query<T>(sql, params)).rows as T[];
}
export async function closeOffDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
export const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
export const actorById = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });
export const as = async <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(database().db, actor, work);
export const today = () => businessDate('Asia/Kolkata');

export const readEnv = (): OffRunEnv => JSON.parse(readFileSync(OFF_ENV_FILE, 'utf8')) as OffRunEnv;
export function writeEnv(env: OffRunEnv): void {
  mkdirSync(dirname(OFF_ENV_FILE), { recursive: true });
  writeFileSync(OFF_ENV_FILE, JSON.stringify(env));
}

/** A seat in the Quality department with a person in it, linked to a login. */
export async function makePerson(input: {
  seatCode: string;
  title: string;
  fullName: string;
  userId: string;
  email: string;
  reportsTo?: string;
}): Promise<string> {
  const org = await orgId();
  await query(
    `insert into positions (org_id, code) values ($1, $2) on conflict (org_id, code) do nothing`,
    [org, input.seatCode],
  );
  await query(
    `insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id, reports_to_position_id)
     select $1, p.id, '2020-04-01', 'active', $3, d.id, g.id,
            (select id from legal_entities where org_id = $1 and code = 'DHE'),
            (select id from positions where org_id = $1 and code = $4)
       from positions p, departments d, grades g
      where p.org_id = $1 and p.code = $2 and d.org_id = $1 and d.name = 'Quality' and g.org_id = $1 and g.code = 'L6'
        and not exists (select 1 from position_versions x where x.position_id = p.id)`,
    [org, input.seatCode, input.title, input.reportsTo ?? null],
  );
  const [person] = await query<{ id: string }>(
    `insert into people (org_id, full_name, work_email, user_id, import_ref)
     values ($1, $2, $3, $4, $5) returning id`,
    [org, input.fullName, input.email, input.userId, `${OFF_IMPORT_REF}${input.seatCode}`],
  );
  await query(
    `insert into employments (org_id, person_id, position_id, start_date, source)
     select $1, $2, p.id, '2024-04-01', 'off-e2e' from positions p where p.org_id = $1 and p.code = $3`,
    [org, person!.id, input.seatCode],
  );
  await query(
    `insert into employment_details (org_id, employment_id, employee_code, date_of_joining)
     select $1, e.id, $3, '2024-04-01' from employments e where e.person_id = $2`,
    [org, person!.id, input.seatCode],
  );
  return person!.id;
}

/**
 * Lets time pass for a resignation the story has just raised: it was raised `days` ago (as if last
 * week), so the last working day HR approves can be yesterday and the browser sees "after the last
 * working day" on the real date. Only this package's own, still pending, case is touched; history
 * guards are switched off for this one statement.
 */
export async function resignedDaysAgo(caseId: string, days: number): Promise<string> {
  const start = addDays(today(), -days);
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    await c.query(
      `update exit_cases set raised_on = $2, notice_start = $2, proposed_last_day = $3
        where id = $1 and stage = 'pending'
          and person_id in (select id from people where import_ref like $4)`,
      [caseId, start, addDays(today(), -1), `${OFF_IMPORT_REF}%`],
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  return start;
}

/** What the worker does each hour: people past their last working day become former employees. */
export const runDaily = () => runOffboardingDaily(database().db, { now: new Date() });

/** What the worker does after letters are prepared: the PDFs, with a real browser and storage. */
export async function makeLetters(): Promise<{ ready: number; failed: number }> {
  const renderer = createChromiumPdfRenderer();
  try {
    return await runExitLetters(database().db, { renderer, store: getObjectStore() });
  } finally {
    await renderer.close();
  }
}

/** The exit case of a person of this package (the newest). */
export async function caseOf(personId: string): Promise<{ id: string; stage: string }> {
  const [row] = await query<{ id: string; stage: string }>(
    `select id, stage from exit_cases where person_id = $1 order by created_at desc limit 1`,
    [personId],
  );
  return row!;
}

/**
 * Removes what earlier runs of this package made, and only that. Approval requests it opened are
 * closed (the trail is never deleted). History guards are switched off for this clean-up only.
 */
export async function restoreOffData(): Promise<void> {
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    const ids = async (sql: string, params: unknown[]) =>
      (await c.query<{ id: string }>(sql, params)).rows.map((r) => r.id);
    const run = (sql: string, params: unknown[]) => c.query(sql, params);
    const people = await ids(`select id from people where import_ref like $1`, [
      `${OFF_IMPORT_REF}%`,
    ]);
    const cases = await ids(`select id from exit_cases where person_id = any($1)`, [people]);
    const changes = await ids(`select id from exit_case_changes where case_id = any($1)`, [cases]);
    const settlementIds = await ids(`select id from settlements where person_id = any($1)`, [
      people,
    ]);
    const clearances = await ids(`select id from asset_clearances where person_id = any($1)`, [
      people,
    ]);
    const handovers = await ids(`select id from asset_handovers where person_id = any($1)`, [
      people,
    ]);
    const requisitionIds = await ids(
      `select id from requisitions where position_id in (select id from positions where code like 'OFF-%')`,
      [],
    );
    const requests = await ids(
      `select id from approval_requests where entity_id = any($1) or entity_id = any($2)
          or entity_id = any($3) or entity_id = any($4) or entity_id = any($5)`,
      [cases, changes, settlementIds, clearances, requisitionIds],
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
    await run(`delete from exit_letters where case_id = any($1)`, [cases]);
    await run(`delete from exit_interviews where case_id = any($1)`, [cases]);
    await run(`delete from exit_clearance_items where case_id = any($1)`, [cases]);
    await run(`delete from exit_events where case_id = any($1)`, [cases]);
    await run(`delete from exit_case_changes where id = any($1)`, [changes]);
    await run(`delete from exit_cases where id = any($1)`, [cases]);
    await run(`delete from settlement_events where settlement_id = any($1)`, [settlementIds]);
    await run(`delete from settlement_recoveries where settlement_id = any($1)`, [settlementIds]);
    await run(`delete from settlements where id = any($1)`, [settlementIds]);
    await run(`delete from asset_clearance_lines where clearance_id = any($1)`, [clearances]);
    await run(`delete from asset_clearances where id = any($1)`, [clearances]);
    await run(`delete from asset_holdings where handover_id = any($1)`, [handovers]);
    await run(`delete from asset_handovers where id = any($1)`, [handovers]);
    // Requisitions raised for this package's seats in the story.
    await run(`delete from requisitions where id = any($1)`, [requisitionIds]);
    await run(
      `delete from employment_details where employment_id in (select id from employments where person_id = any($1))`,
      [people],
    );
    await run(`delete from employments where person_id = any($1)`, [people]);
    await run(`delete from people where id = any($1)`, [people]);
    await run(
      `delete from position_versions where position_id in (select id from positions where code like 'OFF-%')`,
      [],
    );
    await run(`delete from positions where code like 'OFF-%'`, []);
    // Earlier runs' sign-ins stay, as the audit names them, but are no longer offered to choose:
    // two signatories of one name would make the choice ambiguous.
    await run(
      `update users set status = 'disabled' where name = any($1) and email like 'org-e2e-%'`,
      [Object.values(OFF_PEOPLE)],
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/**
 * The web server reads "now" for payroll, settlements, attendance, leave, expenses and period close
 * from these files, which
 * every run shares in the temp folder and not all put back. Removed for this package's projects (the
 * real date, or the run's pinned one, applies), the earlier pins kept aside; `restoreClocks` puts
 * them back.
 */
const CLOCK_FILES = [
  PAYROLL_CLOCK_FILE,
  ATTENDANCE_CLOCK_FILE,
  LEAVE_CLOCK_FILE,
  EXPENSES_CLOCK_FILE,
  CLOSE_CLOCK_FILE,
];

export function unpinClocks(): void {
  if (existsSync(OFF_CLOCKS_SAVED)) return;
  mkdirSync(dirname(OFF_CLOCKS_SAVED), { recursive: true });
  const saved = CLOCK_FILES.map((file) => (existsSync(file) ? readFileSync(file, 'utf8') : null));
  writeFileSync(OFF_CLOCKS_SAVED, JSON.stringify(saved));
  for (const file of CLOCK_FILES) rmSync(file, { force: true });
}

export function restoreClocks(): void {
  if (!existsSync(OFF_CLOCKS_SAVED)) return;
  const saved = JSON.parse(readFileSync(OFF_CLOCKS_SAVED, 'utf8')) as (string | null)[];
  CLOCK_FILES.forEach((file, index) => {
    const value = saved[index];
    if (value) writeFileSync(file, value);
    else rmSync(file, { force: true });
  });
  rmSync(OFF_CLOCKS_SAVED, { force: true });
}
