import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  approveRequest,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { proposePayAssignment } from '@solarhr/module-compensation';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createDb, roles, users } from '@solarhr/db';
import { eq, sql } from '@solarhr/db/orm';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { removePayrollTeam } from '@solarhr/module-payroll-run/testing';
import {
  approveRun,
  createRun,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
  runComputeSweep,
  sendForVerification as sendRun,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addRecovery,
  approveSettlement,
  computeAccrual,
  createBonusRun,
  runStatementSweep,
  sendForVerification,
  setSettlementsClockOverride,
  startSettlement,
  verifySettlement,
} from '@solarhr/module-settlements';
import {
  addBank,
  at,
  closeAttendancePeriod,
  lockAugust,
  pinAllClocks,
  runOutputsSweep,
  startStory,
} from '@solarhr/module-settlements/testing';
import { ASHA_REVISED_ANNUAL, AX_PREFIX, NOW, PREFIX } from './env';

/*
 * Database access for the settlement browser tests only (the e2e database, never production).
 * Everything this package makes sits under its own prefix (the legal entity `WPF`, its seats and people,
 * the logins named `… Demo-Fnf`) and is found again by it, so removing it never touches another
 * package's rows. The web server reads "now" from the payroll run's clock file; the test process uses
 * the story's own instants through the services.
 */

let client: ReturnType<typeof createDb> | undefined;
function database() {
  client ??= createDb(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
/**
 * Restores permissions, workflows and the policies this story needs (the payroll, attendance and
 * settlement policies among them): other packages' browser tests can reset the rules to the seed
 * (the rules tests delete every version not seeded), and this package's projects run late in the
 * chain. Each package seed is idempotent; as in the payroll tests, a refusal to overlap a demo cycle
 * with another package's legal entity is not an error.
 */
export function restoreFnfSeed(): void {
  for (const pkg of [
    '@solarhr/module-attendance',
    '@solarhr/module-period-close',
    '@solarhr/module-compensation',
    '@solarhr/module-payroll-run',
    '@solarhr/module-payroll-outputs',
    '@solarhr/module-settlements',
  ]) {
    try {
      execFileSync('pnpm', ['--filter', pkg, 'seed'], {
        cwd: join(import.meta.dirname, '../../../..'),
        env: { ...process.env },
        stdio: 'pipe',
      });
    } catch (error) {
      if (!String(error).includes('already has cycle settings')) throw error;
    }
  }
}

export async function closeFnfDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
const orgId = async () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

/** Fixes the server's clock on the story's instant (the payroll run's own file, same instant). */
export function pinServerClock(file: string, iso = NOW): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, iso);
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

export const actorOf = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });

/** Removes what an earlier run made: settlements, bonus runs and accruals first, then the outputs and the team. */
export async function removeFnfData(): Promise<void> {
  for (const prefix of [PREFIX, AX_PREFIX]) await removeEntityData(prefix);
  const { db, pool } = database();
  const org = await orgId();
  // WP-39's ledger mappings (ledgers named for this package, from a date no other package's run
  // reads before this one runs).
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(
      sql`delete from payroll_ledger_mappings where org_id = ${org} and ledger_name like '% Demo-Fnf'`,
    );
  });
  // The logins of earlier runs keep their accounts but hold no role, so they never become approvers.
  await pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (select id from users where org_id = $1 and name like '% Demo-Fnf')`,
    [org],
  );
}

async function removeEntityData(prefix: string): Promise<void> {
  const org = await orgId();
  const { db } = database();
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    const entity = sql`(select id from legal_entities where org_id = ${org} and code = ${prefix})`;
    const groups = sql`(select id from payroll_pay_groups where legal_entity_id in ${entity})`;
    const runs = sql`(select id from payroll_runs where pay_group_id in ${groups})`;
    const settled = sql`(select id from settlements where legal_entity_id in ${entity})`;
    const bonus = sql`(select id from bonus_runs where legal_entity_id in ${entity})`;
    const records = sql`(select id::text from settlements where legal_entity_id in ${entity}) union (select id::text from bonus_runs where legal_entity_id in ${entity})`;
    const requests = sql`(select id from approval_requests where entity_type like 'settlements.%' and entity_id::text in (${records}))`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps'])
      await tx.execute(sql`delete from ${sql.raw(table)} where request_id in ${requests}`);
    await tx.execute(sql`delete from approval_requests where id in ${requests}`);
    const docs = sql`(select id from documents where org_id = ${org} and legal_entity_id in ${entity} and (owner_entity_type like 'settlements.%' or owner_entity_type like 'payroll.%'))`;
    await tx.execute(sql`delete from settlement_events where settlement_id in ${settled}`);
    await tx.execute(sql`delete from settlement_recoveries where settlement_id in ${settled}`);
    await tx.execute(sql`delete from settlements where legal_entity_id in ${entity}`);
    await tx.execute(sql`delete from bonus_run_people where run_id in ${bonus}`);
    await tx.execute(sql`delete from bonus_runs where legal_entity_id in ${entity}`);
    await tx.execute(sql`delete from gratuity_accruals where legal_entity_id in ${entity}`);
    await tx.execute(
      sql`delete from payroll_payment_events where payment_id in (select id from payroll_payments where run_id in ${runs})`,
    );
    await tx.execute(sql`delete from payroll_payments where run_id in ${runs}`);
    // WP-39: the after-exit story makes a bank file (released through the approval engine) and a
    // payment advice (a notice to the former employee).
    const fileRequests = sql`(select id from approval_requests where entity_type = 'payroll.bank_file_release' and entity_id::text in (select id::text from payroll_bank_files where run_id in ${runs}))`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps'])
      await tx.execute(sql`delete from ${sql.raw(table)} where request_id in ${fileRequests}`);
    await tx.execute(sql`delete from approval_requests where id in ${fileRequests}`);
    await tx.execute(
      sql`delete from notifications where event_key = 'payroll.payslip.ready' and user_id in (select id from users where org_id = ${org} and name like '% Demo-Fnf')`,
    );
    await tx.execute(sql`delete from payroll_bank_files where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_payslips where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_register_rows where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_output_files where run_id in ${runs}`);
    await tx.execute(sql`delete from payroll_outputs where run_id in ${runs}`);
    await tx.execute(sql`update documents set current_version_id = null where id in ${docs}`);
    await tx.execute(sql`delete from document_versions where document_id in ${docs}`);
    await tx.execute(sql`delete from documents where id in ${docs}`);
  });
  await removePayrollTeam(db, org, prefix);
}

export interface FnfIds {
  entityId: string;
  entityName: string;
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
  settlements: { chetan: string; bala: string; dev: string };
  bonusRunId: string;
}

/**
 * The story the screens are shot on: August locked; Chetan resigned on 18 Sep (30 of 60 days' notice
 * served, a laptop not returned), his settlement checked, approved and paid by the September run, the
 * statement made; Bala leaves on 23 Oct (a draft); Dev is terminated on 23 Oct without notice (his August
 * pay was held), sent for checking; a bonus run for 2026-27 and the September gratuity provision.
 */
export async function createFnfStory(logins: {
  preparer: string;
  verifier: string;
  approver: string;
  chetan: string;
}): Promise<FnfIds> {
  const t = await handle();
  const { db } = database();
  const [preparer, verifier, approver, chetanLogin] = await Promise.all([
    actorOf(logins.preparer),
    actorOf(logins.verifier),
    actorOf(logins.approver),
    actorOf(logins.chetan),
  ]);
  const employee = async (name: string) =>
    (await createCompStaff(t as never, { name: `${name} Demo-Fnf`, roleKey: 'employee' })).actor();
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
        chetan: chetanLogin,
      },
    },
  });
  // Asha's pay is revised down from August (invented): her bonus wage falls within the bonus
  // eligibility wage, so the 2026-27 bonus run has one person who IS eligible for statutory bonus.
  const revision = await withScope(db, st.team.hr, (s) =>
    proposePayAssignment(s, st.team.employments.asha, {
      annualPay: ASHA_REVISED_ANNUAL,
      effectiveFrom: '2026-08-01',
      reason: 'revision',
      note: 'Invented revision for the settlement browser tests.',
    }),
  );
  await withScope(db, st.approver, (s) => approveRequest(s, revision.approvalRequestId));
  await lockAugust(st);
  await runOutputsSweep(db, { deps: {} });
  const p = st.team.fx.persons;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, actor, work);

  // Chetan: resigned, approved by three people.
  pinAllClocks(at('2026-09-20'));
  const chetan = await as(preparer, (s) =>
    startSettlement(s, {
      personId: p.chetan,
      lastWorkingDay: '2026-09-18',
      reason: 'resignation',
      noticeServedDays: 30,
      noticeRequiredDays: 60,
    }),
  );
  await as(preparer, (s) =>
    addRecovery(s, {
      id: chetan.id,
      label: 'Site laptop not returned',
      amountPaise: 2500000n,
      type: 'asset',
    }),
  );
  await as(preparer, (s) => sendForVerification(s, { id: chetan.id }));
  await as(verifier, (s) => verifySettlement(s, { id: chetan.id }));
  await as(approver, (s) => approveSettlement(s, { id: chetan.id }));

  // September: closed, computed, checked, approved, locked (matching Chetan's figures) and paid.
  pinAllClocks(at('2026-09-28'));
  await addBank(
    st,
    'dev',
    7,
    [...PREFIX].reduce((a, c) => a + c.charCodeAt(0), 0),
  );
  await closeAttendancePeriod(st.t, st.team, {
    from: '2026-08-26',
    to: '2026-09-25',
    now: at('2026-09-28'),
  });
  const run = await as(preparer, (s) =>
    createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-09' }),
  );
  await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: at('2026-09-28') }));
  if ((await runComputeSweep(db, { now: at('2026-09-28') })).failed > 0)
    throw new Error('September did not compute');
  await as(preparer, (s) => sendRun(s, { runId: run.id }));
  const variance = await as(verifier, (s) => getVariance(s, { runId: run.id }));
  const flagged = variance.people.filter((x) => x.flagged).map((x) => x.personId);
  if (flagged.length)
    await as(verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
  await as(verifier, (s) => verifyRun(s, { runId: run.id }));
  await as(st.approver, (s) => approveRun(s, { runId: run.id }));
  await as(preparer, (s) => lockRun(s, { runId: run.id }));
  await as(verifier, (s) =>
    recordPayment(
      s,
      { runId: run.id, paidOn: '2026-09-28', bankReference: 'FNF-E2E-0001' },
      { now: at('2026-09-28') },
    ),
  );
  await runOutputsSweep(db, { deps: {} });
  const renderer = createChromiumPdfRenderer();
  try {
    await runStatementSweep(db, { renderer });
  } finally {
    await renderer.close();
  }

  // Bala (a draft) and Dev (sent for checking), both leaving on 23 October.
  pinAllClocks(at('2026-10-27'));
  const bala = await as(preparer, (s) =>
    startSettlement(s, {
      personId: p.bala,
      lastWorkingDay: '2026-10-23',
      reason: 'resignation',
      noticeServedDays: 30,
      noticeRequiredDays: 30,
    }),
  );
  const dev = await as(preparer, (s) =>
    startSettlement(s, {
      personId: p.dev,
      lastWorkingDay: '2026-10-23',
      reason: 'termination',
      noticeServedDays: 0,
      noticeRequiredDays: 30,
    }),
  );
  await as(preparer, (s) => sendForVerification(s, { id: dev.id }));

  // The September provision (September's run is locked: an explicit, audited correction), then the
  // 2026-27 bonus run (opened after the year ends).
  await as(preparer, (s) =>
    computeAccrual(s, {
      legalEntityId: st.team.fx.entityId,
      month: '2026-09-01',
      correction: { reason: 'First provision for September (browser test setup).' },
    }),
  );
  pinAllClocks(at('2027-04-10'));
  const bonus = await as(preparer, (s) =>
    createBonusRun(
      s,
      {
        legalEntityId: st.team.fx.entityId,
        yearOf: '2026-04-01',
        ratePercent: '8.33',
        exGratia: true,
        payMonth: '2027-04-01',
      },
      { now: at('2027-04-10') },
    ),
  );
  pinAllClocks(new Date(NOW));
  setSettlementsClockOverride(null);
  const [entity] = await database()
    .pool.query(`select legal_name from legal_entities where id = $1`, [st.team.fx.entityId])
    .then((r) => r.rows as { legal_name: string }[]);
  return {
    entityId: st.team.fx.entityId,
    entityName: entity!.legal_name,
    persons: p,
    settlements: { chetan: chetan.id, bala: bala.id, dev: dev.id },
    bonusRunId: bonus.id,
  };
}
