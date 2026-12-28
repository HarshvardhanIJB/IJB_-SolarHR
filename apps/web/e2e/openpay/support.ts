import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { findOrgIdBySlug, getEnv, loadActor, withScope } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { openingWorkbook, templateRow } from '@solarhr/module-opening-pay';
import { createRun, setPayrollRunClockOverride } from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  createPayrollTeam,
  removePayrollTeam,
  type TeamKey,
} from '@solarhr/module-payroll-run/testing';
import { roles, users } from '@solarhr/db';
import { eq } from '@solarhr/db/orm';
import { IDS_FILE, NOW, PAYROLL_CLOCK_FILE, PREFIX, SUFFIX } from './env';

/*
 * Database access for the opening pay browser tests only (the e2e database, never production).
 * Everything this package creates sits under a prefix of its own (the legal entity `WPO`, its seats,
 * people and logins named `… Demo-Opening`) and is removed again.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeOpeningDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

export interface OpeningIds {
  runId: string;
  persons: Record<TeamKey, string>;
  names: Record<TeamKey, string>;
  preparerId: string;
}

export const readIds = (): OpeningIds => JSON.parse(readFileSync(IDS_FILE, 'utf8')) as OpeningIds;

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
 * A team with approved pay in a legal entity of its own, employed for years except one who joins in
 * October, and a draft October run: the product's first, so April to September are missing.
 */
export async function createOpeningStory(logins: { preparer: string }): Promise<void> {
  const t = await handle();
  const { pool, db } = database();
  const team = await createPayrollTeam(t, { prefix: PREFIX, joinerStart: '2026-10-05' });
  await addTeamKyc(t, team, { prefix: PREFIX });
  const { persons } = team.fx;
  await pool.query(
    `update people set full_name = replace(full_name, 'Demo-Close', $2) where id = any($1::uuid[])`,
    [Object.values(persons), SUFFIX],
  );
  const names = Object.fromEntries(
    Object.entries(team.fx.names).map(([k, v]) => [k, v.replace('Demo-Close', SUFFIX)]),
  );
  setPayrollRunClockOverride(() => new Date(NOW));
  try {
    const preparer = await loadActor(db, { orgId: t.orgId, userId: logins.preparer });
    const run = await withScope(db, preparer, (s) =>
      createRun(
        s,
        { payGroupId: team.payGroupId, kind: 'regular', month: '2026-10' },
        { now: new Date(NOW) },
      ),
    );
    writeFileSync(
      IDS_FILE,
      JSON.stringify({ runId: run.id, persons, names, preparerId: logins.preparer }),
    );
  } finally {
    setPayrollRunClockOverride(null);
  }
  writeFileSync(PAYROLL_CLOCK_FILE, NOW);
}

export const EARLIER = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'];

/** The employee code the team fixture gave a member. */
export const codeOf = (key: TeamKey) =>
  `${PREFIX}${String(['director', 'head', 'lead', 'asha', 'bala', 'chetan', 'dev'].indexOf(key) + 1).padStart(3, '0')}`;

/** ₹1,00,000 of taxable pay and ₹5,000 of tax a month; `wrong` deducts more tax than was paid. */
export async function figuresFile(
  key: TeamKey,
  options: { wrong?: boolean } = {},
): Promise<Buffer> {
  const { db } = database();
  const actor = await loadActor(db, { orgId: await orgId(), userId: readIds().preparerId });
  const rows = EARLIER.map((month, i) =>
    templateRow({
      employeeCode: codeOf(key),
      month,
      taxable: 10_000_000n,
      taxDeducted: options.wrong && i === 0 ? 20_000_000n : 500_000n,
    }),
  );
  const bytes = await withScope(db, actor, (s) => openingWorkbook(s, rows, new Date(NOW)));
  return Buffer.from(bytes);
}

/** Removes the figures, team and logins of this package, and the clock. */
export async function removeOpeningData(): Promise<void> {
  rmSync(PAYROLL_CLOCK_FILE, { force: true });
  const org = await orgId();
  const { pool, db } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const persons = `select id from people where org_id = $1 and full_name like $2`;
    const params = [org, `%${SUFFIX}`];
    const batches = `select distinct batch_id from opening_pay_records where person_id in (${persons})`;
    const ids = (await c.query(`${batches}`, params)).rows.map(
      (r: { batch_id: string }) => r.batch_id,
    );
    const requests = `select id from approval_requests where entity_type = 'opening_pay.batch' and entity_id::text = any($1)`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps'])
      await c.query(`delete from ${table} where request_id in (${requests})`, [ids]);
    await c.query(`delete from approval_requests where id in (${requests})`, [ids]);
    await c.query(`delete from opening_pay_records where batch_id::text = any($1)`, [ids]);
    await c.query(`delete from opening_pay_batches where id::text = any($1)`, [ids]);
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
