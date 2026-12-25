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
import { approvalRequests, legalEntities, roles, users, payrollPayments } from '@solarhr/db';
import { createTestClient } from '@solarhr/db/testing';
import { and, eq, sql } from '@solarhr/db/orm';
import { proposeBankAccount } from '@solarhr/module-people';
import { proposeLayout, regeneratePayslip } from '@solarhr/module-payroll-outputs';
import { boxedExample } from '@solarhr/module-payroll-outputs/pure';
import { actorByEmail, REVIEWER_EMAIL } from '@solarhr/module-compensation/testing';
import { removePayrollTeam } from '@solarhr/module-payroll-run/testing';
import {
  addDebitAccount,
  lockAugust,
  lockSeptember,
  lockSupplementary,
  pinClocks,
  runOutputsSweep,
  startStory,
  setClock,
  at,
} from '@solarhr/module-payroll-outputs/testing';
import { NOW, PREFIX } from './env';

/*
 * Database access for the payroll outputs browser tests only (the e2e database, never production).
 * Everything this package creates sits under a prefix of its own (the legal entity `WPY`, its seats and
 * people, the logins named `… Demo-Out`) and is found again by id, so removing it never touches another
 * package's rows. The web server reads its clock from the payroll run's clock file; the test process
 * uses the same instant for everything it does through the services.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeOutputsDb(): Promise<void> {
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

/** Removes what an earlier run made: the outputs first (the append-only guards are off for the owner), then the team. */
export async function removeOutputsData(): Promise<void> {
  const org = await orgId();
  const { db, pool } = database();
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    const entity = sql`(select id from legal_entities where org_id = ${org} and code = ${PREFIX})`;
    const groups = sql`(select id from payroll_pay_groups where legal_entity_id in ${entity})`;
    const runs = sql`(select id from payroll_runs where pay_group_id in ${groups})`;
    const files = sql`(select id from payroll_bank_files where run_id in ${runs})`;
    const docs = sql`(select id from documents where org_id = ${org} and legal_entity_id in ${entity} and owner_entity_type like 'payroll.%')`;
    const layouts = sql`(select id::text from payroll_document_layouts where legal_entity_id in ${entity})`;
    const requests = sql`(select id from approval_requests where (entity_type = 'payroll.bank_file_release' and entity_id::text in (select id::text from payroll_bank_files where run_id in ${runs})) or (entity_type = 'payroll.document_layout_change' and entity_id::text in ${layouts}))`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps'])
      await tx.execute(sql`delete from ${sql.raw(table)} where request_id in ${requests}`);
    await tx.execute(sql`delete from approval_requests where id in ${requests}`);
    await tx.execute(
      sql`delete from payroll_payment_events where payment_id in (select id from payroll_payments where run_id in ${runs})`,
    );
    await tx.execute(sql`delete from payroll_payments where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_bank_files where id in ${files}`);
    await tx.execute(sql`delete from payroll_payslips where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_document_layouts where legal_entity_id in ${entity}`);
    await tx.execute(sql`delete from payroll_register_rows where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_output_files where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_outputs where run_id in ${runs}`);
    await tx.execute(sql`update documents set current_version_id = null where id in ${docs}`);
    await tx.execute(sql`delete from document_versions where document_id in ${docs}`);
    await tx.execute(sql`delete from documents where id in ${docs}`);
    await tx.execute(
      sql`delete from notifications where event_key = 'payroll.payslip.ready' and user_id in (select id from users where org_id = ${org} and name like '%Demo-Close')`,
    );
    await tx.execute(
      sql`delete from payroll_ledger_mappings where org_id = ${org} and created_by in (select id from users where org_id = ${org} and name like '% Demo-Out')`,
    );
  });
  await removePayrollTeam(db, org, PREFIX);
  // The logins of earlier runs keep their accounts but no longer hold any role, so they never show up
  // as approvers or releasers of a later run.
  await pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (select id from users where org_id = $1 and (name like '% Demo-Out' or name like '% Demo-Close'))`,
    [org],
  );
}

export interface OutputsIds {
  entityId: string;
  payGroupId: string;
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
  runs: { aug: string; sep: string; supp: string };
  debitAccountId: string;
}

/** The story the screens are shot on: August (a held person, an award) and September (late loss of pay) locked, with their outputs made; a supplementary run locked and its outputs made. */
export async function createOutputsStory(logins: {
  preparer: string;
  verifier: string;
  releaser: string;
  employees: { asha: string; bala: string; chetan: string };
}): Promise<OutputsIds> {
  const t = await handle();
  const renderer = createChromiumPdfRenderer();
  try {
    const [preparer, verifier, releaser, asha, bala, chetan] = await Promise.all([
      actorOf(logins.preparer),
      actorOf(logins.verifier),
      actorOf(logins.releaser),
      actorOf(logins.employees.asha),
      actorOf(logins.employees.bala),
      actorOf(logins.employees.chetan),
    ]);
    const st = await startStory(t as never, {
      prefix: PREFIX,
      clock: at('2026-09-28'),
      logins: { preparer, verifier, releaser, employees: { asha, bala, chetan } },
    });
    const debitAccountId = await addDebitAccount(st);
    const aug = await lockAugust(st);
    const sep = await lockSeptember(st);
    const supp = await lockSupplementary(st);
    await runOutputsSweep(database().db, { deps: { renderer } });
    setClock(st, new Date(NOW));
    return {
      entityId: st.team.fx.entityId,
      payGroupId: st.team.payGroupId,
      persons: st.team.fx.persons,
      runs: { aug, sep, supp },
      debitAccountId,
    };
  } finally {
    await renderer.close();
  }
}

/** The worker's pass, once, with a renderer (the web server has none). */
export async function runWorkerOnce(): Promise<void> {
  const renderer = createChromiumPdfRenderer();
  try {
    await runOutputsSweep(database().db, { deps: { renderer } });
  } finally {
    await renderer.close();
  }
}

/** The payment references of a run, by person name (for the bank's answer file the test writes). */
export async function referencesOf(
  runId: string,
): Promise<{ reference: string; status: string; personId: string }[]> {
  const rows = await database()
    .db.select({
      reference: payrollPayments.reference,
      status: payrollPayments.status,
      personId: payrollPayments.personId,
    })
    .from(payrollPayments)
    .where(and(eq(payrollPayments.runId, runId)));
  return rows;
}

/** Bala's bank details are corrected (a new account from September) and approved by a second person. */
export async function correctBankAccount(personId: string, name: string): Promise<void> {
  const t = await handle();
  const hr = await t.actor('hradmin');
  const reviewer = await actorByEmail(t as never, REVIEWER_EMAIL);
  const proposed = await withScope(database().db, hr, (s) =>
    proposeBankAccount(s, personId, {
      accountHolderName: name,
      bankName: 'Demo Bank',
      ifsc: 'DEMO0000001',
      accountType: 'savings',
      accountNumber: '500077766655',
      effectiveFrom: '2026-09-01',
    }),
  );
  await withScope(database().db, reviewer, (s) => approveRequest(s, proposed.approvalRequestId));
}

export { pinClocks };

/** The id of a person's payslip in a run (for the screens that open one by address). */
export async function slipId(runId: string, personId: string): Promise<string> {
  const { payrollPayslips } = await import('@solarhr/db');
  const [row] = await database()
    .db.select({ id: payrollPayslips.id })
    .from(payrollPayslips)
    .where(and(eq(payrollPayslips.runId, runId), eq(payrollPayslips.personId, personId)));
  if (!row) throw new Error('no payslip');
  return row.id;
}

/** The logins the setup signed in, for work done through the services. */
export interface OutputsLogins {
  maker: string;
  viewer: string;
}

/** The slip's file drawn again, in whatever layout now applies. */
export async function redrawSlip(logins: OutputsLogins, slip: string): Promise<void> {
  const maker = await actorOf(logins.maker);
  await withScope(database().db, maker, (s) => regeneratePayslip(s, { slipId: slip }));
  await runWorkerOnce();
}

/** The legal name of this package's own entity, as the screen lists it. */
export async function entityName(entityId: string): Promise<string> {
  const [row] = await database()
    .db.select({ name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.id, entityId));
  return row!.name;
}

/**
 * A company payslip layout for this package's own entity, sent by the maker and approved by the
 * second person, and one slip drawn in it. `removeCompanyLayout` puts both back.
 */
export async function drawSlipInCompanyLayout(
  logins: OutputsLogins,
  entityId: string,
  slip: string,
): Promise<void> {
  const { db } = database();
  const maker = await actorOf(logins.maker);
  const { id } = await withScope(db, maker, (s) =>
    proposeLayout(s, {
      document: 'payslip',
      legalEntityId: entityId,
      effectiveFrom: '2026-08-01',
      layout: boxedExample(),
    }),
  );
  const [request] = await db
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.entityType, 'payroll.document_layout_change'),
        eq(approvalRequests.entityId, id),
      ),
    );
  await withScope(db, await actorOf(logins.viewer), (s) => approveRequest(s, request!.id));
  await redrawSlip(logins, slip);
}

export async function removeCompanyLayout(
  logins: OutputsLogins,
  entityId: string,
  slip: string,
): Promise<void> {
  await database().db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(sql`delete from payroll_document_layouts where legal_entity_id = ${entityId}`);
  });
  await redrawSlip(logins, slip);
}
