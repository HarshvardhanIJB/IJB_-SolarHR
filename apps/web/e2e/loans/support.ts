import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  approveRequest,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { and, desc, eq } from '@solarhr/db/orm';
import { approvalRequests, roles, users } from '@solarhr/db';
import { createTestClient } from '@solarhr/db/testing';
import { addMonths, disburseLoan, requestLoan } from '@solarhr/module-loans';
import { createPayrollTeam, removePayrollTeam } from '@solarhr/module-payroll-run/testing';
import { IDS_FILE, PREFIX, STORY, SUFFIX } from './env';

/*
 * Database access for the loans browser tests only (the e2e database, never production). Everything this
 * package creates sits under a prefix of its own (the legal entity `WPL`, its seats `WPL-…`, people and
 * logins named `… Demo-Loan`) and is found again by name, so removing it never touches another
 * package's rows. Loans work on the real day (the services take no test clock), so the story fixes no
 * clock and the screens assert no date.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeLoansDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}
export const actorOf = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });
const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(database().db, actor, work);
export const sql = <R = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  database()
    .pool.query(text, params)
    .then((r) => r.rows as R[]);

/** Permissions and workflows of every package the story touches (other packages' tests can reset the rules). All idempotent. */
export function restoreSeeds(): void {
  for (const pkg of [
    '@solarhr/module-attendance',
    '@solarhr/module-period-close',
    '@solarhr/module-compensation',
    '@solarhr/module-payroll-run',
    '@solarhr/module-loans',
  ]) {
    try {
      execFileSync('pnpm', ['--filter', pkg, 'seed'], {
        cwd: join(import.meta.dirname, '../../../..'),
        env: { ...process.env },
        stdio: 'pipe',
      });
    } catch (error) {
      // Period close's demo cycle may meet another package's cycle settings; grants and workflows are already restored.
      if (!String(error).includes('already has cycle settings')) throw error;
    }
  }
}

export interface StoryLogins {
  asha: string;
  bala: string;
  hr: string;
  approver: string;
  payer: string;
}

/** What the screens and the story refer to. */
export interface StoryIds {
  entityId: string;
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
  logins: StoryLogins;
  loans: { waiting: string; running: string };
  /** Serial of the running loan, as the Record shows it. */
  runningSerial: string;
}

export async function removeLoansData(): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const persons = `select id from people where org_id = $1 and full_name like $2`;
    const loanIds = `select id from loans where org_id = $1 and person_id in (${persons})`;
    const changeIds = `select id from loan_changes where loan_id in (${loanIds})`;
    const requests = `select id from approval_requests where org_id = $1 and entity_id in (${loanIds} union ${changeIds})`;
    const params = [org, `% ${SUFFIX}`];
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(`delete from ${table} where request_id in (${requests})`, params);
    }
    await c.query(
      `delete from approval_requests where org_id = $1 and entity_id in (${loanIds} union ${changeIds})`,
      params,
    );
    await c.query(`delete from loan_recoveries where loan_id in (${loanIds})`, params);
    await c.query(`delete from loan_changes where loan_id in (${loanIds})`, params);
    await c.query(`delete from loan_instalments where loan_id in (${loanIds})`, params);
    await c.query(`delete from loans where id in (${loanIds})`, params);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  await removePayrollTeam(database().db, org, PREFIX);
  // The logins of earlier runs keep their accounts but hold no role, so they never show up as approvers of a later run.
  await pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (select id from users where org_id = $1 and name like $2)`,
    [org, `% ${SUFFIX}`],
  );
  await pool.query(`update users set status = 'disabled' where org_id = $1 and name like $2`, [
    org,
    `% ${SUFFIX}`,
  ]);
}

/** The handle the test kit takes: the database, the organisation, the seeded roles by key and the seeded users by e-mail key. */
async function handle() {
  const org = await orgId();
  const { db } = database();
  const roleIds = new Map(
    (await db.select({ id: roles.id, key: roles.key }).from(roles).where(eq(roles.orgId, org))).map(
      (r) => [r.key, r.id],
    ),
  );
  const userIds = new Map(
    (
      await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.orgId, org))
    ).map((u) => [u.email, u.id]),
  );
  const userId = (key: string) => {
    const id = userIds.get(`${key}@demo.solarhr.test`);
    if (!id) throw new Error(`No seeded user ${key}`);
    return id;
  };
  return {
    client: database() as never,
    orgId: org,
    id: (name: string) => {
      const id = roleIds.get(name.replace(/^role:/, ''));
      if (!id) throw new Error(`No seeded role ${name}`);
      return id;
    },
    userId,
    actor: (key: string) => loadActor(db, { orgId: org, userId: userId(key) }),
  };
}

/** The first of a month two months ahead: never in the past, whatever hour of the month the tests run. */
export function safeStartMonth(): string {
  return addMonths(`${new Date().toISOString().slice(0, 7)}-01`, 2);
}

/** The organisation's day (India) as the services compute it. */
export function indiaToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

/** The approval request deciding a record, latest first. */
async function approvalOf(entityType: string, entityId: string): Promise<string> {
  const [row] = await database()
    .db.select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(eq(approvalRequests.entityType, entityType), eq(approvalRequests.entityId, entityId)),
    )
    .orderBy(desc(approvalRequests.submittedAt));
  return row!.id;
}

/** A second person approves a loan (or a change to one) through the approval engine, as the product does. */
export async function approve(
  approver: Actor,
  entityId: string,
  entityType = 'loans.loan',
): Promise<void> {
  const id = await approvalOf(entityType, entityId);
  await as(approver, (s) => approveRequest(s, id, { comment: null }));
}

/** Makes an approved loan paid out, by the payer, through the service. */
export async function payOut(payer: Actor, loanId: string, reference: string): Promise<void> {
  await as(payer, (s) => disburseLoan(s, loanId, { reference, paidOn: indiaToday() }));
}

/**
 * The story the screens are shot on, made through the services the way the product makes it: a team of
 * invented people in a legal entity of their own, and two loans. HR raises a ₹30,000 loan for Asha
 * (waiting for approval) and a ₹60,000 loan for Bala; another HR administrator approves Bala's and the
 * payroll person pays it out.
 */
export async function createLoansStory(logins: StoryLogins): Promise<StoryIds> {
  const t = await handle();
  const { pool } = database();
  const team = await createPayrollTeam(t, { prefix: PREFIX, joinerStart: '2026-08-10' });
  const { persons } = team.fx;
  // The team's names end in the fixture's suffix; give them this package's own, then link the story's logins.
  await pool.query(
    `update people set full_name = replace(full_name, 'Demo-Close', $2) where id = any($1::uuid[])`,
    [Object.values(persons), SUFFIX],
  );
  for (const key of ['asha', 'bala'] as const) {
    await pool.query(`update people set user_id = $1 where id = $2`, [logins[key], persons[key]]);
  }
  const [hr, approver, payer] = await Promise.all(
    (['hr', 'approver', 'payer'] as const).map((k) => actorOf(logins[k])),
  );
  const startMonth = safeStartMonth();
  const waiting = await as(hr!, (s) =>
    requestLoan(s, {
      personId: persons.asha,
      kind: 'loan',
      principal: STORY.waiting.principal.toString(),
      instalments: STORY.waiting.instalments,
      startMonth,
      purpose: STORY.waiting.purpose,
    }),
  );
  const running = await as(hr!, (s) =>
    requestLoan(s, {
      personId: persons.bala,
      kind: 'loan',
      principal: STORY.running.principal.toString(),
      instalments: STORY.running.instalments,
      startMonth,
      purpose: STORY.running.purpose,
    }),
  );
  await approve(approver!, running.id);
  await payOut(payer!, running.id, STORY.payoutReference);
  return {
    entityId: team.fx.entityId,
    persons,
    logins,
    loans: { waiting: waiting.id, running: running.id },
    runningSerial: running.serial,
  };
}

export function readIds(): StoryIds {
  return JSON.parse(readFileSync(IDS_FILE, 'utf8')) as StoryIds;
}
