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
import { storeOwnedDocument } from '@solarhr/core/documents';
import { eq } from '@solarhr/db/orm';
import { roles, users } from '@solarhr/db';
import { createTestClient } from '@solarhr/db/testing';
import {
  addDependant,
  createEndorsement,
  createPolicy,
  openWindow,
  recordClaim,
  listMembers,
  saveTerms,
  setPolicyStatus,
  submitEnrolment,
} from '@solarhr/module-benefits';
import { saveListRow } from '@solarhr/module-people';
import { createPayrollTeam, removePayrollTeam } from '@solarhr/module-payroll-run/testing';
import { FAMILY, HOSPITAL, IDS_FILE, POLICY, PREFIX, SUFFIX } from './env';

/*
 * Database access for the benefits browser tests only (the e2e database, never production). Everything
 * sits in a legal entity of its own (`WBE`), the policy is offered to that entity alone and every name
 * ends in `Demo-Cover`, so nothing shows to another package's people and cleanup finds it all again.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeBenefitsDb(): Promise<void> {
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

/** Permissions and workflows of every package the story touches (other packages' tests can reset the rules). */
export function restoreSeeds(): void {
  for (const pkg of [
    '@solarhr/module-compensation',
    '@solarhr/module-payroll-run',
    '@solarhr/module-benefits',
  ]) {
    execFileSync('pnpm', ['--filter', pkg, 'seed'], {
      cwd: join(import.meta.dirname, '../../../..'),
      env: { ...process.env },
      stdio: 'pipe',
    });
  }
}

export interface StoryLogins {
  asha: string;
  bala: string;
  chetan: string;
  hr: string;
  approver: string;
}

export interface StoryIds {
  policyId: string;
  persons: Record<'asha' | 'bala' | 'chetan' | 'dev', string>;
  /** Chetan's approved enrolment's waiting successor, for the approval screen. */
  waitingEnrolmentId: string;
}

export function indiaToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

export async function removeBenefitsData(): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const persons = `select id from people where org_id = $1 and full_name like $2`;
    const policies = `select id from benefit_policies where org_id = $1 and name like $2`;
    const enrolments = `select id from benefit_enrolments where person_id in (${persons})`;
    const requests = `select id from approval_requests where org_id = $1 and entity_id in (${enrolments})`;
    const params = [org, `% ${SUFFIX}`];
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps'])
      await c.query(`delete from ${table} where request_id in (${requests})`, params);
    await c.query(
      `delete from approval_requests where org_id = $1 and entity_id in (${enrolments})`,
      params,
    );
    const documents = `select id from documents where org_id = $1 and subject_user_id in (${persons})
      and owner_entity_type like 'benefits.%'`;
    await c.query(
      `delete from document_upload_intents where org_id = $1 and owner_entity_type like 'benefits.%'
        and subject_user_id in (${persons})`,
      params,
    );
    await c.query(`delete from document_versions where document_id in (${documents})`, params);
    await c.query(`delete from documents where id in (${documents})`, params);
    await c.query(`delete from benefit_endorsement_lines where person_id in (${persons})`, params);
    await c.query(`delete from benefit_endorsements where policy_id in (${policies})`, params);
    await c.query(`delete from benefit_claim_events where person_id in (${persons})`, params);
    await c.query(`delete from benefit_claims where person_id in (${persons})`, params);
    await c.query(`delete from benefit_cards where person_id in (${persons})`, params);
    await c.query(`delete from benefit_premium_recoveries where person_id in (${persons})`, params);
    await c.query(`delete from benefit_deductions where person_id in (${persons})`, params);
    await c.query(`delete from benefit_members where person_id in (${persons})`, params);
    await c.query(`delete from benefit_enrolment_members where person_id in (${persons})`, params);
    await c.query(`delete from benefit_enrolments where person_id in (${persons})`, params);
    await c.query(`delete from benefit_windows where person_id in (${persons})`, params);
    await c.query(`delete from benefit_dependants where person_id in (${persons})`, params);
    await c.query(`delete from benefit_esi_cover where person_id in (${persons})`, params);
    await c.query(`delete from family_members where person_id in (${persons})`, params);
    await c.query(
      `delete from benefit_policy_rates where version_id in
        (select id from benefit_policy_versions where policy_id in (${policies}))`,
      params,
    );
    await c.query(`delete from benefit_policy_versions where policy_id in (${policies})`, params);
    await c.query(`delete from benefit_policies where id in (${policies})`, params);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  await removePayrollTeam(database().db, org, PREFIX);
  await pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (select id from users where org_id = $1 and name like $2)`,
    [org, `% ${SUFFIX}`],
  );
  await pool.query(`update users set status = 'disabled' where org_id = $1 and name like $2`, [
    org,
    `% ${SUFFIX}`,
  ]);
}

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

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * The team and the policy the screens and the story use, made through the services: a health policy of
 * the team's own company; windows opened by HR for the three employees; Chetan enrolled with a spouse
 * and approved (with a claim and a first insurer list), and a change of Chetan's left waiting.
 */
export async function createBenefitsStory(logins: StoryLogins): Promise<StoryIds> {
  const t = await handle();
  const { pool } = database();
  const team = await createPayrollTeam(t, { prefix: PREFIX, joinerStart: '2026-04-06' });
  const { persons } = team.fx;
  await pool.query(
    `update people set full_name = replace(full_name, 'Demo-Close', $2) where id = any($1::uuid[])`,
    [Object.values(persons), SUFFIX],
  );
  for (const key of ['asha', 'bala', 'chetan'] as const)
    await pool.query(`update people set user_id = $1, full_name = $3 where id = $2`, [
      logins[key],
      persons[key],
      `${key[0]!.toUpperCase()}${key.slice(1)} ${{ asha: 'Pillai', bala: 'Menon', chetan: 'Nair' }[key]} ${SUFFIX}`,
    ]);
  const [hr, approver, chetan] = await Promise.all(
    (['hr', 'approver', 'chetan'] as const).map((k) => actorOf(logins[k])),
  );
  for (const key of ['asha', 'bala', 'chetan'] as const)
    await as(hr!, (s) =>
      saveListRow(s, persons[key], 'family', { ...FAMILY[key], isDependent: true }),
    );

  const today = indiaToday();
  const from = `${today.slice(0, 7)}-01`;
  const next = new Date(`${from}T00:00:00Z`);
  next.setUTCFullYear(next.getUTCFullYear() + 1);
  next.setUTCDate(0);
  const { id: policyId } = await as(hr!, (s) =>
    createPolicy(s, {
      kind: 'health',
      name: POLICY.name,
      insurer: POLICY.insurer,
      policyNumber: POLICY.number,
      periodFrom: from,
      periodTo: next.toISOString().slice(0, 10),
      legalEntityIds: [team.fx.entityId],
      employmentTypes: null,
      excludesEsi: false,
    }),
  );
  const rate = (memberClass: 'self' | 'spouse', premium: string, employee: string) => ({
    gradeId: null,
    memberClass,
    sumInsured: '50000000',
    premium,
    employee,
  });
  await as(hr!, (s) =>
    saveTerms(s, policyId, {
      effectiveFrom: from,
      covers: [
        { memberClass: 'self', minAge: null, maxAge: null, maxCount: null },
        { memberClass: 'spouse', minAge: 18, maxAge: 70, maxCount: 1 },
      ],
      deductionStart: 'cover_month',
      partMonth: 'full_month',
      unpaidLeave: 'deduct',
      exitCover: 'month_end',
      rates: [rate('self', '900000', '240000'), rate('spouse', '900000', '360000')],
    }),
  );
  await as(hr!, (s) => setPolicyStatus(s, policyId, 'active'));

  const closes = new Date(`${today}T00:00:00Z`);
  closes.setUTCDate(closes.getUTCDate() + 14);
  for (const key of ['asha', 'bala', 'chetan'] as const)
    await as(hr!, (s) =>
      openWindow(s, {
        personId: persons[key],
        policyId,
        closesOn: closes.toISOString().slice(0, 10),
        note: 'Cover starts with the new policy.',
      }),
    );

  const proof = await as(chetan!, async (s) => {
    const stored = await storeOwnedDocument(s, {
      typeKey: 'benefit_proof',
      ownerEntityType: 'benefits.proof',
      ownerEntityId: persons.chetan,
      title: 'Proof for insurance',
      fileName: 'proof.png',
      mediaType: 'image/png',
      bytes: PNG,
    });
    return stored.document.id;
  });
  const spouse = await as(chetan!, (s) =>
    addDependant(s, {
      relationship: 'spouse',
      fullName: FAMILY.chetan.fullName,
      dateOfBirth: FAMILY.chetan.dateOfBirth,
      proofDocumentId: proof,
    }),
  );
  const first = await as(chetan!, (s) =>
    submitEnrolment(s, { policyId, dependantIds: [spouse.id] }),
  );
  await as(approver!, (s) => approveRequest(s, first.approvalRequestId, { comment: null }));
  await as(hr!, (s) => createEndorsement(s, policyId));
  const members = await as(hr!, (s) => listMembers(s, { policyId }));
  const patient = members.find((m) => m.fullName === FAMILY.chetan.fullName)!;
  await as(chetan!, (s) =>
    recordClaim(s, {
      memberId: patient.id,
      mode: 'cashless',
      hospital: HOSPITAL,
      admittedOn: today,
      claimed: '1850000',
    }),
  );
  // A change waiting: the spouse taken off again (a second window from HR).
  await as(hr!, (s) =>
    openWindow(s, {
      personId: persons.chetan,
      policyId,
      closesOn: closes.toISOString().slice(0, 10),
      note: 'Asked to change who is covered.',
    }),
  );
  const waiting = await as(chetan!, (s) => submitEnrolment(s, { policyId, dependantIds: [] }));
  return {
    policyId,
    persons: {
      asha: persons.asha,
      bala: persons.bala,
      chetan: persons.chetan,
      dev: persons.dev,
    },
    waitingEnrolmentId: waiting.id,
  };
}

export function readIds(): StoryIds {
  return JSON.parse(readFileSync(IDS_FILE, 'utf8')) as StoryIds;
}
