import { readFileSync } from 'node:fs';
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
import {
  approveCycle,
  computeCycleNow,
  createCycle,
  createScheme,
  enterInput,
  seedIncentives,
  sendForVerification,
  verifyCycle,
  type SchemeSpec,
} from '@solarhr/module-incentives';
import { createPayrollTeam, removePayrollTeam } from '@solarhr/module-payroll-run/testing';
import { IDS_FILE, PREFIX, STORY, SUFFIX } from './env';

/*
 * Database access for the incentives browser tests only (the e2e database, never production). Everything
 * this package creates sits under a prefix of its own (the legal entity `VINCEN`, its seats `VINCEN-…`,
 * people and logins named `… Demo-Inc`) and is found again by name, so removing it never touches another
 * package's rows. Incentives work on the organisation's real day; the story's periods (August and
 * September 2026) are over on any day the tests run, so no clock is pinned and no "today" is asserted.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeIncentivesDb(): Promise<void> {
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

/** Permissions, workflows, the pay component and the statement template (reference data; idempotent). */
export async function restoreSeeds(): Promise<void> {
  await seedIncentives(database().db, await orgId());
}

export interface StoryLogins {
  asha: string;
  bala: string;
  maker: string;
  verifier: string;
  approver: string;
  entry: string;
}

export interface StoryIds {
  entityId: string;
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
  logins: StoryLogins;
  schemeId: string;
  augustCycle: string;
  septemberCycle: string;
  septemberSerial: string;
}

export async function removeIncentivesData(): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const params = [org, `% ${SUFFIX}`];
    const schemes = `select id from incentive_schemes where org_id = $1 and code = '${STORY.scheme.code}'`;
    const cycles = `select id from incentive_cycles where org_id = $1 and scheme_id in (${schemes})`;
    const packs = `select pack_key from incentive_schemes where org_id = $1 and code = '${STORY.scheme.code}'`;
    const requests = `select id from approval_requests where org_id = $1 and (entity_id in (${cycles}) or entity_id::text in (select id::text from rule_versions where org_id = $1 and pack_key in (${packs})))`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(`delete from ${table} where request_id in (${requests})`, params.slice(0, 1));
    }
    await c.query(`delete from approval_requests where id in (${requests})`, params.slice(0, 1));
    await c.query(
      `delete from incentive_statements where cycle_id in (${cycles})`,
      params.slice(0, 1),
    );
    await c.query(`delete from incentive_lines where cycle_id in (${cycles})`, params.slice(0, 1));
    await c.query(
      `delete from incentive_cycle_inputs where cycle_id in (${cycles})`,
      params.slice(0, 1),
    );
    await c.query(
      `delete from incentive_cycle_events where cycle_id in (${cycles})`,
      params.slice(0, 1),
    );
    await c.query(`delete from incentive_cycles where id in (${cycles})`, params.slice(0, 1));
    await c.query(
      `delete from incentive_inputs where scheme_id in (${schemes})`,
      params.slice(0, 1),
    );
    await c.query(
      `delete from rule_field_provenance where org_id = $1 and version_id in (select id from rule_versions where org_id = $1 and pack_key in (${packs}))`,
      params.slice(0, 1),
    );
    await c.query(
      `delete from rule_versions where org_id = $1 and pack_key in (${packs})`,
      params.slice(0, 1),
    );
    await c.query(
      `delete from rule_packs where org_id = $1 and key in (${packs})`,
      params.slice(0, 1),
    );
    await c.query(`delete from incentive_schemes where id in (${schemes})`, params.slice(0, 1));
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

const SPEC: SchemeSpec = {
  measureKey: 'panels',
  eligibleDepartments: '',
  eligibleGrades: '',
  eligibleDesignations: '',
  eligiblePeople: '',
  noticeEligible: false,
  rounding: 'nearest',
  capPerCycle: '0',
  capPerYear: '0',
  capYear: 'fy',
  cycle: 'monthly',
  cycleAnchor: '2026-08-01',
  payComponent: 'incentive',
  personPart: 'by_day',
  cutoffDay: 1,
  shortCycle: 'prorate',
  slabMode: 'all_units',
  slabs: [{ upTo: null, rate: '1000' }],
};

/**
 * The story the screens are shot on, made through the services the way the product makes it: a team of
 * invented people in a legal entity of their own, a slab scheme of ₹1,000 a unit defined by one person and
 * approved by another, units entered by an executive for August and September, and the August cycle taken
 * through all its stages. Its payment is recorded the way a payroll run's lock does (the run itself is
 * told in the module's own database test): the lines are marked paid, the cycle paid, statements queued.
 */
export async function createIncentivesStory(logins: StoryLogins): Promise<StoryIds> {
  const t = await handle();
  const { pool } = database();
  const org = await orgId();
  const team = await createPayrollTeam(t, { prefix: PREFIX, joinerStart: '2026-08-10' });
  const { persons } = team.fx;
  await pool.query(
    `update people set full_name = replace(full_name, 'Demo-Close', $2) where id = any($1::uuid[])`,
    [Object.values(persons), SUFFIX],
  );
  for (const key of ['asha', 'bala'] as const)
    await pool.query(`update people set user_id = $1 where id = $2`, [logins[key], persons[key]]);
  const [maker, verifier, approver, entry] = await Promise.all(
    (['maker', 'verifier', 'approver', 'entry'] as const).map((k) => actorOf(logins[k])),
  );

  const made = await as(maker!, (s) =>
    createScheme(s, {
      code: STORY.scheme.code,
      name: STORY.scheme.name,
      kind: 'slab',
      effectiveFrom: '2026-08-01',
      spec: SPEC,
    }),
  );
  const versionRow = await pool.query(
    `select id from rule_versions where org_id = $1 and version_key = $2`,
    [org, made.versionId],
  );
  const ruleRequest = await approvalOf('rules.version', versionRow.rows[0].id as string);
  await as(approver!, (s) => approveRequest(s, ruleRequest, { comment: null }));

  const units = (key: 'asha' | 'bala', value: string, month: '08' | '09') =>
    as(entry!, (s) =>
      enterInput(s, {
        schemeId: made.id,
        measure: 'value',
        personId: persons[key],
        ref: '',
        periodFrom: `2026-${month}-01`,
        periodTo: month === '08' ? '2026-08-31' : '2026-09-30',
        occurredOn: `2026-${month}-15`,
        value,
        shares: [],
        evidence: `Site log, ${month === '08' ? 'August' : 'September'}`,
      }),
    );
  await units('asha', STORY.august.asha, '08');
  await units('bala', STORY.august.bala, '08');
  await units('asha', STORY.september.asha, '09');
  await units('bala', STORY.september.bala, '09');

  const august = await as(maker!, (s) => createCycle(s, { schemeId: made.id }));
  await as(maker!, (s) => computeCycleNow(s, august.id));
  await as(maker!, (s) => sendForVerification(s, { cycleId: august.id }));
  await as(verifier!, (s) => verifyCycle(s, { cycleId: august.id }));
  await as(approver!, (s) => approveCycle(s, { cycleId: august.id }));
  // Paid, as a payroll run's lock records it.
  const run = '00000000-0000-4000-8000-0000000e2e44';
  await pool.query(
    `update incentive_lines set paid_run_id = $2, paid_on = '2026-08-31' where cycle_id = $1 and amount_paise > 0`,
    [august.id, run],
  );
  await pool.query(
    `update incentive_cycles set status = 'paid', paid_on = '2026-08-31' where id = $1`,
    [august.id],
  );
  await pool.query(
    `insert into incentive_statements (org_id, cycle_id, person_id)
       select distinct org_id, cycle_id, person_id from incentive_lines where cycle_id = $1 and amount_paise > 0
       on conflict do nothing`,
    [august.id],
  );
  const september = await as(maker!, (s) => createCycle(s, { schemeId: made.id }));
  return {
    entityId: team.fx.entityId,
    persons,
    logins,
    schemeId: made.id,
    augustCycle: august.id,
    septemberCycle: september.id,
    septemberSerial: september.serial,
  };
}

export function readIds(): StoryIds {
  return JSON.parse(readFileSync(IDS_FILE, 'utf8')) as StoryIds;
}
