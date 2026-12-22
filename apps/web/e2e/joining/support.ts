import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { hashPassword } from 'better-auth/crypto';
import {
  businessDate,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { getObjectStore } from '@solarhr/core/storage';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestClient } from '@solarhr/db/testing';
import { addDays, runLetterSweep, runUndertakingSweep } from '@solarhr/module-joining';
import { makeJoiner, type MadeJoiner } from '@solarhr/module-joining/testing';
import {
  BUDDY_IMPORT_REF,
  JNG_ENV_FILE,
  JNG_PREFIX,
  JOINERS,
  MANAGER_IMPORT_REF,
  MY_PHONES,
  type JoiningRunEnv,
} from './env';

/*
 * Database helpers for the joining browser tests (the e2e database only): a clean start, a manager and a
 * buddy with seats of this package's own, joiners with accepted offers and verified cases made through the
 * modules' own services (the case and the joining open by their hooks), the worker's sweeps run by hand
 * (a real browser makes the PDFs, the real storage keeps them) and a cleanup that removes only what this
 * package created. All people are invented.
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 }));

export async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await database().pool.query<T>(sql, params)).rows as T[];
}
export async function closeJoiningDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
export const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
export const actorById = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });
export const as = async <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(database().db, actor, work);
export const orgToday = () => businessDate('Asia/Kolkata');
export const runDates = () => ({
  today: orgToday(),
  joiningDate: addDays(orgToday(), 10),
  validUntil: addDays(orgToday(), 7),
});

export function readEnv(): JoiningRunEnv {
  return JSON.parse(readFileSync(JNG_ENV_FILE, 'utf8')) as JoiningRunEnv;
}
export function writeEnv(env: JoiningRunEnv): void {
  mkdirSync(dirname(JNG_ENV_FILE), { recursive: true });
  writeFileSync(JNG_ENV_FILE, JSON.stringify(env));
}

const PERSON_TABLES = [
  'person_details',
  'person_addresses',
  'family_members',
  'person_nominees',
  'emergency_contacts',
  'education_records',
  'prior_experiences',
  'person_identifiers',
  'person_bank_accounts',
  'person_identity_documents',
  'person_pf_history',
  'person_nomination_members',
  'person_references',
  'person_declarations',
  'person_pre_joining',
];

/**
 * Removes what earlier runs of this package made, and only that: its applications (found by its own
 * phone numbers) with their offers, cases and joinings, the people those made (and the manager and buddy),
 * the employments, pay assignments, letters and logins of converted joiners, its candidates, openings,
 * requisitions and seats. Approval requests of the changes it made are closed (the approval trail is
 * never deleted) so they leave every inbox. Rows of other packages are never touched. The database's
 * own triggers keep history rows from being deleted, so they are switched off for this clean-up only.
 */
export async function restoreJoiningData(): Promise<void> {
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    const ids = async (sql: string, params: unknown[]) =>
      (await c.query<{ id: string }>(sql, params)).rows.map((r) => r.id);
    const applications = await ids(`select id from applications where phone = any($1)`, [
      MY_PHONES,
    ]);
    const joinings = await ids(`select id from joinings where application_id = any($1)`, [
      applications,
    ]);
    const personIds = await ids(
      `select id from people where import_ref = any($1) or id in (select person_id from joinings where id = any($2))`,
      [[MANAGER_IMPORT_REF, BUDDY_IMPORT_REF], joinings],
    );
    const userIds = (
      await c.query<{ user_id: string }>(
        `select user_id from people where id = any($1) and user_id is not null`,
        [personIds],
      )
    ).rows.map((r) => r.user_id);
    const jobs = await ids(`select id from employments where person_id = any($1)`, [personIds]);
    const candidates = await ids(`select id from candidates where phone = any($1)`, [MY_PHONES]);
    // The approvals of what this package's people got stay as history, closed.
    const requests = await ids(
      `select id from approval_requests where
          (entity_type = 'compensation.pay_assignment' and entity_id in (select id from pay_assignments where employment_id = any($1)))
       or (entity_type = 'compensation.contribution_setting' and entity_id in (select id from contribution_settings where employment_id = any($1)))
       or (entity_type = 'joining.conversion' and entity_id in (select id from joining_conversions where joining_id = any($2)))
       or (entity_type = 'joining.probation_decision' and entity_id in (select id from joining_probation_reviews where employment_id = any($1)))
       or (entity_type like 'people.%' and entity_id in (select id from person_identifiers where person_id = any($3) union select id from person_bank_accounts where person_id = any($3)))`,
      [jobs, joinings, personIds],
    );
    await c.query(
      `update approval_request_steps set status = 'cancelled' where request_id = any($1) and status in ('active','waiting')`,
      [requests],
    );
    await c.query(
      `update approval_assignments set status = 'superseded' where request_id = any($1) and status = 'pending'`,
      [requests],
    );
    await c.query(
      `update approval_requests set status = 'withdrawn' where id = any($1) and status in ('pending','sent_back')`,
      [requests],
    );
    const run = (sql: string, params: unknown[]) => c.query(sql, params);
    await run(`delete from pay_assignments where employment_id = any($1)`, [jobs]);
    await run(`delete from contribution_settings where employment_id = any($1)`, [jobs]);
    await run(
      `delete from appointment_letters where offer_id in (select id from offers where application_id = any($1))`,
      [applications],
    );
    await run(`delete from attendance_punches where person_id = any($1)`, [personIds]);
    await run(`delete from attendance_daily_records where person_id = any($1)`, [personIds]);
    await run(`delete from employment_details where employment_id = any($1)`, [jobs]);
    await run(`delete from joining_letters where person_id = any($1)`, [personIds]);
    await run(`delete from joining_probation_reviews where person_id = any($1)`, [personIds]);
    await run(`delete from joining_probation_periods where person_id = any($1)`, [personIds]);
    await run(`delete from employments where person_id = any($1)`, [personIds]);
    await run(`delete from joining_acknowledgements where person_id = any($1)`, [personIds]);
    await run(`delete from joinings where id = any($1)`, [joinings]);
    await run(
      `delete from onboarding_forms where case_id in (select id from onboarding_cases where application_id = any($1))`,
      [applications],
    );
    await run(`delete from onboarding_cases where application_id = any($1)`, [applications]);
    if (personIds.length > 0) {
      for (const table of PERSON_TABLES)
        await run(`delete from ${table} where person_id = any($1)`, [personIds]);
      await run(`delete from people where id = any($1)`, [personIds]);
    }
    if (userIds.length > 0) {
      await run(`delete from role_assignments where user_id = any($1)`, [userIds]);
      await run(`delete from notifications where user_id = any($1)`, [userIds]);
      await run(`delete from sessions where user_id = any($1)`, [userIds]);
      await run(`delete from accounts where user_id = any($1)`, [userIds]);
      await run(`delete from two_factors where user_id = any($1)`, [userIds]);
      await run(`delete from users where id = any($1) and email like 'jng-%'`, [userIds]);
    }
    const candidateUsers = await ids(
      `select id from users where phone_number = any($1) and user_type = 'candidate'`,
      [MY_PHONES],
    );
    await run(`delete from offers where application_id = any($1)`, [applications]);
    await run(
      `delete from candidate_messages where application_id = any($1) or candidate_id = any($2)`,
      [applications, candidates],
    );
    await run(`delete from applications where id = any($1)`, [applications]);
    await run(`delete from candidate_notes where candidate_id = any($1)`, [candidates]);
    await run(`delete from candidate_tag_links where candidate_id = any($1)`, [candidates]);
    await run(
      `delete from candidate_duplicates where candidate_a_id = any($1) or candidate_b_id = any($1)`,
      [candidates],
    );
    await run(`delete from candidates where id = any($1)`, [candidates]);
    if (candidateUsers.length > 0) {
      await run(`delete from role_assignments where user_id = any($1)`, [candidateUsers]);
      await run(`delete from notifications where user_id = any($1)`, [candidateUsers]);
      await run(`delete from sessions where user_id = any($1)`, [candidateUsers]);
      await run(`delete from accounts where user_id = any($1)`, [candidateUsers]);
      await run(`delete from verifications where identifier = any($1)`, [MY_PHONES]).catch(
        () => undefined,
      );
      await run(`delete from users where id = any($1)`, [candidateUsers]);
    }
    await run(`delete from job_openings where slug like $1`, [`${JNG_PREFIX.toLowerCase()}-%`]);
    await run(`delete from requisitions where number like $1`, [`REQ/${JNG_PREFIX}/%`]);
    await run(
      `delete from position_versions where position_id in (select id from positions where code like $1)`,
      [`${JNG_PREFIX}-%`],
    );
    await run(`delete from positions where code like $1`, [`${JNG_PREFIX}-%`]);
    await run(`delete from notifications where event_key like 'joining.%'`, []);
    await run(
      `update joining_settings set probation_max_total_months = 12, probation_due_soon_days = 30`,
      [],
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/** A person with a seat of this package's own and a login: the joiners' manager and the buddy. */
export async function makeColleague(input: {
  seatCode: string;
  title: string;
  fullName: string;
  userId: string;
  importRef: string;
  /** Fixed, so a screenshot of the welcome page is the same on every run. */
  workEmail: string;
  reportsToSeat: string | null;
  grade: string;
}): Promise<string> {
  const id = await orgId();
  await query(
    `insert into positions (org_id, code) values ($1, $2) on conflict (org_id, code) do nothing`,
    [id, input.seatCode],
  );
  await query(
    `insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id, reports_to_position_id)
     select $1, p.id, '2024-04-01', 'active', $3, d.id, g.id,
            (select v.legal_entity_id from position_versions v where v.department_id = d.id and v.legal_entity_id is not null limit 1),
            (select id from positions where org_id = $1 and code = $5)
       from positions p, departments d, grades g
      where p.org_id = $1 and p.code = $2 and d.org_id = $1 and d.name = 'Quality' and g.org_id = $1 and g.code = $4
        and not exists (select 1 from position_versions x where x.position_id = p.id)`,
    [id, input.seatCode, input.title, input.grade, input.reportsToSeat],
  );
  const [person] = await query<{ id: string }>(
    `insert into people (org_id, full_name, work_email, user_id, import_ref)
     select $1, $2, $5, u.id, $4 from users u where u.id = $3 returning id`,
    [id, input.fullName, input.userId, input.importRef, input.workEmail],
  );
  await query(
    `insert into employments (org_id, person_id, position_id, start_date, source)
     select $1, $2, p.id, '2024-04-01', 'joining-e2e' from positions p where p.org_id = $1 and p.code = $3`,
    [id, person!.id, input.seatCode],
  );
  return person!.id;
}

/** Makes one joiner through the services, with the real browser for the letters and the real storage. */
export async function joinerFor(
  key: string,
  env: { joiningDate: string; validUntil: string },
  hr: Actor,
  approver: Actor,
  managerEmail: string,
): Promise<MadeJoiner> {
  const person = JOINERS[key]!;
  const renderer = createChromiumPdfRenderer();
  try {
    return await makeJoiner(
      {
        db: database().db,
        pool: database().pool,
        orgId: await orgId(),
        hr,
        approver,
        renderer,
        deps: { store: getObjectStore() },
        prefix: JNG_PREFIX,
      },
      key,
      {
        name: person.name,
        phone: person.phone,
        joiningDate: env.joiningDate,
        validUntil: env.validUntil,
        managerEmail,
        ...(person.locationKind ? { locationKind: person.locationKind } : {}),
        ...(person.verified === false ? { verified: false } : {}),
      },
    );
  } finally {
    await renderer.close();
  }
}

/** What the worker does: makes the copies of undertakings and the probation letters (a real browser, the real storage). */
export async function makeDocuments(): Promise<{ copies: number; letters: number }> {
  const renderer = createChromiumPdfRenderer();
  try {
    const deps = { renderer, store: getObjectStore() };
    const copies = await runUndertakingSweep(database().db, deps);
    const letters = await runLetterSweep(database().db, deps);
    if (copies.failed > 0 || letters.failed > 0) throw new Error('A document could not be made');
    return { copies: copies.ready, letters: letters.ready };
  } finally {
    await renderer.close();
  }
}

/** Publishes the probation letter templates (HR does this through the template approval; the tests do it directly). */
export async function publishLetterTemplates(): Promise<void> {
  await query(
    `update document_template_versions set status = 'published', published_at = coalesce(published_at, now())
      where status = 'draft' and template_id in (select id from document_templates where key like 'joining_%letter')`,
  );
}

/**
 * Gives the converted employee of the screens a password so the browser can sign in without a story of its own.
 * The flow test does it the way a person does: "Forgot password" with the phone code.
 */
export async function setPassword(userId: string, password: string): Promise<void> {
  const id = await orgId();
  const hash = await hashPassword(password);
  await query(
    `insert into accounts (org_id, user_id, account_id, provider_id, password) values ($1, $2::uuid, $2::text, 'credential', $3)`,
    [id, userId, hash],
  );
}

export const uniqueEmail = (name: string) =>
  `jng-${name}-${randomBytes(3).toString('hex')}@demo.solarhr.test`;
export { JOINERS };
