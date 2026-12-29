import { readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { setPayrollRunClockOverride } from '@solarhr/module-payroll-run';
import { createPayrollTeam, removePayrollTeam } from '@solarhr/module-payroll-run/testing';
import { proposeWindow } from '@solarhr/module-tax-declarations';
import { IDS_FILE, NOW, PAYROLL_CLOCK_FILE, PREFIX, SEATS, SUFFIX, TAX_YEAR } from './env';

/*
 * Database access for the tax browser tests only (the e2e database, never production). Everything
 * this package creates sits under a prefix of its own (the legal entity `WPT`, its seats, people and
 * logins named `… Demo-Taxflow`) and the dates it sets are removed again, so nothing it adds is left
 * on the shared organisation.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeTaxDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
const actorOf = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });

export interface TaxIds {
  persons: Record<'desktop' | 'phone', string>;
}

export const readIds = (): TaxIds => JSON.parse(readFileSync(IDS_FILE, 'utf8')) as TaxIds;

/** The handle the test kit takes: the database, the organisation, seeded roles and users. */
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

/**
 * A team with approved pay in a legal entity of its own, the two employees' logins put on their
 * people, and this year's dates proposed by payroll and approved by HR: declaring open until 30
 * November, proofs until January, accepted amounts only from January.
 */
export async function createTaxStory(logins: {
  desktop: string;
  phone: string;
  payroll: string;
  hr: string;
}): Promise<void> {
  const t = await handle();
  const { pool, db } = database();
  const team = await createPayrollTeam(t, { prefix: PREFIX, joinerStart: '2026-08-10' });
  const { persons } = team.fx;
  await pool.query(
    `update people set full_name = replace(full_name, 'Demo-Close', $2) where id = any($1::uuid[])`,
    [Object.values(persons), SUFFIX],
  );
  for (const key of ['desktop', 'phone'] as const) {
    await pool.query(`update people set user_id = $1 where id = $2`, [
      logins[key],
      persons[SEATS[key]],
    ]);
    await pool.query(
      `update users set name = (select full_name from people where id = $2) where id = $1`,
      [logins[key], persons[SEATS[key]]],
    );
  }
  setPayrollRunClockOverride(() => new Date(NOW));
  try {
    const payroll = await actorOf(logins.payroll);
    const window = await withScope(db, payroll, (s) =>
      proposeWindow(s, {
        taxYear: TAX_YEAR,
        declareOpens: '2026-04-01',
        declareCloses: '2026-11-30',
        proofOpens: '2026-04-01',
        proofCloses: '2027-01-31',
        verifiedOnlyFrom: '2027-01',
      }),
    );
    const [request] = await db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, 'tax.declaration_window'),
          eq(approvalRequests.entityId, window.id),
        ),
      )
      .orderBy(desc(approvalRequests.submittedAt));
    const hr = await actorOf(logins.hr);
    await withScope(db, hr, (s) => approveRequest(s, request!.id, { comment: null }));
  } finally {
    setPayrollRunClockOverride(null);
  }
  writeFileSync(
    IDS_FILE,
    JSON.stringify({ persons: { desktop: persons.director, phone: persons.head } }),
  );
  writeFileSync(PAYROLL_CLOCK_FILE, NOW);
}

/** Removes the declarations, proofs, dates, team and logins of this package, and the clock. */
export async function removeTaxData(): Promise<void> {
  rmSync(PAYROLL_CLOCK_FILE, { force: true });
  const org = await orgId();
  const { pool, db } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const persons = `select id from people where org_id = $1 and full_name like $2`;
    const logins = `select id from users where org_id = $1 and name like $2`;
    const params = [org, `%${SUFFIX}`];
    const windows = `select id from tax_windows where org_id = $1 and created_by in (${logins})`;
    const reopens = `select id from tax_regime_reopens where person_id in (${persons})`;
    const requests = `select id from approval_requests where org_id = $1 and entity_id::text in
      (select id::text from tax_windows where id in (${windows})
       union select id::text from tax_regime_reopens where id in (${reopens}))`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps'])
      await c.query(`delete from ${table} where request_id in (${requests})`, params);
    await c.query(`delete from approval_requests where id in (${requests})`, params);
    const proofs = `select document_id from tax_proofs where person_id in (${persons})`;
    await c.query(`delete from document_versions where document_id in (${proofs})`, params);
    await c.query(`delete from documents where id in (${proofs})`, params);
    for (const table of [
      'tax_proofs',
      'tax_proof_decisions',
      'tax_regime_reopens',
      'tax_declarations',
    ])
      await c.query(`delete from ${table} where person_id in (${persons})`, params);
    await c.query(`delete from tax_windows where id in (${windows})`, params);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  await removePayrollTeam(db, org, PREFIX);
  // The logins keep their accounts but hold no role, so they never turn up as approvers later.
  await pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (select id from users where org_id = $1 and name like $2)`,
    [org, `%${SUFFIX}`],
  );
  await pool.query(`update users set status = 'disabled' where org_id = $1 and name like $2`, [
    org,
    `%${SUFFIX}`,
  ]);
}
