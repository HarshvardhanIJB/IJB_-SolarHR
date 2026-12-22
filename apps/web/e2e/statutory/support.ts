import { join } from 'node:path';
import { pinClockFile, restoreClockFile } from '../shared/clock-files';
import {
  approveRequest,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { roles, users } from '@solarhr/db';
import { createTestClient } from '@solarhr/db/testing';
import { eq, sql } from '@solarhr/db/orm';
import { proposeIdentifier } from '@solarhr/module-people';
import {
  actorByEmail,
  createCompStaff,
  REVIEWER_EMAIL,
} from '@solarhr/module-compensation/testing';
import { removePayrollTeam } from '@solarhr/module-payroll-run/testing';
import {
  addRegistrations,
  addStatutoryIds,
  at,
  lockAugust,
  pinClocks,
  revisePay,
  runOutputsSweep,
  setClock,
  startStory,
} from '@solarhr/module-statutory/testing';
import {
  generateFile,
  openObligation,
  prepareFiling,
  runRegisterSweep,
  type ObligationKind,
} from '@solarhr/module-statutory';
import { NOW, PREFIX } from './env';

/*
 * Database access for the statutory browser tests only (the e2e database, never production). Everything
 * this package creates sits under a prefix of its own (the legal entity `WPS`, its seats and people, the
 * logins named `… Demo-Stat`) and is found again by id, so removing it never touches another package's
 * rows. The web server reads its clock from the payroll run's clock file; the test process uses the same
 * instant for everything it does through the services.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeStatDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
const orgId = async () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

/** Where the clock file's record is kept (the group's own git-ignored folder). */
const CLOCKS_DIR = join(import.meta.dirname, '.auth');

/** Fixes the server's clock on the story's instant (the payroll run's own file, same instant). */
export function pinServerClock(file: string, iso = NOW): void {
  pinClockFile(file, CLOCKS_DIR, iso);
}

/** Puts the clock file back exactly as found (removed when there was none). */
export function restoreServerClock(file: string): void {
  restoreClockFile(file, CLOCKS_DIR);
}

export async function handle() {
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

export const actorOf = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });

/** Removes what an earlier run made: filings and files first (the append-only guards are off for the owner), then the outputs and the team. */
export async function removeStatData(): Promise<void> {
  const org = await orgId();
  const { db, pool } = database();
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    const entity = sql`(select id from legal_entities where org_id = ${org} and code = ${PREFIX})`;
    const groups = sql`(select id from payroll_pay_groups where legal_entity_id in ${entity})`;
    const runs = sql`(select id from payroll_runs where pay_group_id in ${groups})`;
    const obligations = sql`(select id from statutory_obligations where legal_entity_id in ${entity})`;
    const filings = sql`(select id from statutory_filings where legal_entity_id in ${entity})`;
    const challans = sql`(select id::text from statutory_challans where legal_entity_id in ${entity})`;
    const docs = sql`(select id from documents where org_id = ${org} and legal_entity_id in ${entity} and (owner_entity_type like 'statutory.%' or owner_entity_type like 'payroll.%'))`;
    const requests = sql`(select id from approval_requests where entity_type = 'statutory.challan' and entity_id::text in ${challans})`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps'])
      await tx.execute(sql`delete from ${sql.raw(table)} where request_id in ${requests}`);
    await tx.execute(sql`delete from approval_requests where id in ${requests}`);
    await tx.execute(sql`delete from statutory_reminders where obligation_id in ${obligations}`);
    await tx.execute(sql`delete from statutory_challans where legal_entity_id in ${entity}`);
    await tx.execute(sql`delete from statutory_filing_files where filing_id in ${filings}`);
    await tx.execute(sql`delete from statutory_filing_runs where filing_id in ${filings}`);
    await tx.execute(sql`delete from statutory_filings where legal_entity_id in ${entity}`);
    await tx.execute(sql`delete from statutory_obligations where legal_entity_id in ${entity}`);
    await tx.execute(sql`delete from statutory_owners where legal_entity_id in ${entity}`);
    await tx.execute(sql`delete from statutory_register_files where legal_entity_id in ${entity}`);
    await tx.execute(
      sql`delete from legal_entity_registrations where legal_entity_id in ${entity}`,
    );
    await tx.execute(
      sql`delete from payroll_payment_events where payment_id in (select id from payroll_payments where run_id in ${runs})`,
    );
    await tx.execute(sql`delete from payroll_payments where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_bank_files where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_payslips where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_register_rows where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_output_files where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_outputs where run_id in ${runs}`);
    await tx.execute(sql`update documents set current_version_id = null where id in ${docs}`);
    await tx.execute(sql`delete from document_versions where document_id in ${docs}`);
    await tx.execute(sql`delete from documents where id in ${docs}`);
    await tx.execute(
      sql`delete from notifications where event_key in ('statutory.obligation.reminder') and user_id in (select id from users where org_id = ${org} and name like '% Demo-Stat')`,
    );
  });
  await removePayrollTeam(db, org, PREFIX);
  // The logins of earlier runs keep their accounts but no longer hold any role, so they never show up
  // as approvers of a later run.
  await pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (select id from users where org_id = $1 and name like '% Demo-Stat')`,
    [org],
  );
}

export interface StatIds {
  entityId: string;
  entityName: string;
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
  runs: { aug: string };
  /** Obligations of August 2026 by kind (PF and ESI are prepared by the story; ESI also has its file). */
  obligations: { pf: string; esi: string; pt: string; tds: string };
}

/** The story the screens are shot on: August locked with its outputs made, UAN missing for one person, ESI cover for another. */
export async function createStatStory(logins: {
  preparer: string;
  verifier: string;
}): Promise<StatIds> {
  const t = await handle();
  const [preparer, verifier] = await Promise.all([
    actorOf(logins.preparer),
    actorOf(logins.verifier),
  ]);
  // Employees need logins of their own (their record points at them); none of them signs in here.
  const employee = async (name: string) =>
    (await createCompStaff(t as never, { name: `${name} Demo-Stat`, roleKey: 'employee' })).actor();
  const st = await startStory(t as never, {
    prefix: PREFIX,
    clock: at('2026-09-28'),
    logins: {
      preparer,
      verifier,
      releaser: verifier,
      employees: {
        asha: await employee('Asha'),
        bala: await employee('Bala'),
        chetan: await employee('Chetan'),
      },
    },
  });
  await addRegistrations(st);
  await addStatutoryIds(st, { withoutUan: ['bala'], esic: ['asha'] });
  await revisePay(st, 'asha', '24000000');
  const aug = await lockAugust(st);
  await runOutputsSweep(database().db, { deps: {} });
  setClock(st, new Date(NOW));
  const open = async (kind: ObligationKind, stateCode: string | null = null) =>
    (
      await withScope(database().db, preparer, (s) =>
        openObligation(s, {
          legalEntityId: st.team.fx.entityId,
          kind,
          stateCode,
          periodFrom: '2026-08-01',
        }),
      )
    ).obligationId;
  const obligations = {
    pf: await open('pf'),
    esi: await open('esi'),
    pt: await open('pt', 'MH'),
    tds: await open('tds_deposit'),
  };
  // ESI is prepared and its file made, so the screens can show a finished return.
  const prepared = await withScope(database().db, preparer, (s) =>
    prepareFiling(s, { obligationId: obligations.esi }),
  );
  if (!prepared.ok) throw new Error('ESI was not prepared');
  await withScope(database().db, preparer, (s) =>
    generateFile(s, { obligationId: obligations.esi }),
  );
  const [entity] = await database()
    .pool.query(`select legal_name from legal_entities where id = $1`, [st.team.fx.entityId])
    .then((r) => r.rows as { legal_name: string }[]);
  return {
    entityId: st.team.fx.entityId,
    entityName: entity!.legal_name,
    persons: st.team.fx.persons,
    runs: { aug },
    obligations,
  };
}

/** The UAN of the person who had none is put on file and approved by a second person (so PF can be prepared). */
export async function addMissingUan(personId: string): Promise<void> {
  const t = await handle();
  const hr = await t.actor('hradmin');
  const reviewer = await actorByEmail(t as never, REVIEWER_EMAIL);
  const proposed = await withScope(database().db, hr, (s) =>
    proposeIdentifier(s, personId, {
      kind: 'uan',
      value: '100999000001',
      effectiveFrom: '2026-01-01',
    }),
  );
  await withScope(database().db, reviewer, (s) => approveRequest(s, proposed.approvalRequestId));
}

/** The worker's pass for registers, once, with a renderer (the web server has none). */
export async function runWorkerOnce(): Promise<void> {
  const renderer = createChromiumPdfRenderer();
  try {
    await runRegisterSweep(database().db, { deps: { renderer } });
  } finally {
    await renderer.close();
  }
}

export { pinClocks };
