import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pinClockFile, restoreClockFile } from '../shared/clock-files';
import { execFileSync } from 'node:child_process';
import {
  approveRequest,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { roles, users } from '@solarhr/db';
import { createTestClient } from '@solarhr/db/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { setLeaveClockOverride } from '@solarhr/module-leave';
import { proposeBankAccount } from '@solarhr/module-people';
import { requestLateLossOfPay, setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  addOneOffPeople,
  approveRun,
  createRun,
  listAdjustmentTypes,
  listRunPeople,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
  requestAdjustment,
  requestHold,
  runComputeSweep,
  selectRelease,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
  getVariance,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  removePayrollTeam,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { eq, and, desc } from '@solarhr/db/orm';
import { approvalRequests } from '@solarhr/db';
import { MONTHS, NOW, PAYROLL_CLOCK_FILE, PREFIX } from './env';

/*
 * Database access for the payroll-run browser tests only (the e2e database, never production).
 * Everything this package creates sits under a prefix of its own (the legal entity `WPQ`, its seats
 * `WPQ-…`, the people and logins named `…Demo-Close` and `…Demo-Pay`) and is found again by id, so
 * removing it never touches another package's rows. The server reads its clock from a file; the test
 * process uses the same instant for everything it does through the services.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}

export async function closePayrollDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}

let current = new Date(NOW);
/** Moves the clocks of the test process (period close, attendance, leave, payroll) to one instant. */
export function setNow(iso: string): void {
  current = new Date(iso);
  for (const set of [
    setClockOverride,
    setLeaveClockOverride,
    setPeriodCloseClockOverride,
    setPayrollRunClockOverride,
  ])
    set(() => current);
}
setNow(NOW);

const at = (date: string, hhmm = '10:00') =>
  new Date(zonedMs(date, hhmm, 'Asia/Kolkata')).toISOString();

/** Where the clock file's record is kept (the group's own git-ignored folder). */
const CLOCKS_DIR = join(import.meta.dirname, '.auth');

/** Fixes the server's clock on the story's instant (the first call remembers what the file held). */
export function pinServerClock(iso = NOW): void {
  pinClockFile(PAYROLL_CLOCK_FILE, CLOCKS_DIR, iso);
}

/** Puts the payroll clock file back exactly as found (removed when there was none). */
export function restoreServerClock(): void {
  restoreClockFile(PAYROLL_CLOCK_FILE, CLOCKS_DIR);
}

/** Restores permissions, workflows, the payroll policy and the catalogue (other packages' tests can reset the rules). All idempotent. */
export function restorePayrollSeed(): void {
  for (const pkg of [
    '@solarhr/module-attendance',
    '@solarhr/module-period-close',
    '@solarhr/module-compensation',
    '@solarhr/module-payroll-run',
  ]) {
    try {
      execFileSync('pnpm', ['--filter', pkg, 'seed'], {
        cwd: join(import.meta.dirname, '../../../..'),
        env: { ...process.env },
        stdio: 'pipe',
      });
    } catch (error) {
      // The demo cycle goes in last; another package's tests may have left a legal entity with cycle
      // settings of its own, which the database refuses to overlap. Grants and workflows are already restored.
      if (!String(error).includes('already has cycle settings')) throw error;
    }
  }
}

export async function removePayrollData(): Promise<void> {
  const org = await orgId();
  await removePayrollTeam(database().db, org, PREFIX);
  // The payroll logins of earlier runs keep their accounts but no longer hold any role, so they never
  // show up as approvers or verifiers of a later run (their names would repeat in the approval trail).
  await database().pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (select id from users where org_id = $1 and name like '% Demo-Pay')`,
    [org],
  );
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

export interface StoryLogins {
  preparer: string;
  verifier: string;
  approver: string;
  payer: string;
}

export interface StoryIds {
  entityId: string;
  payGroupId: string;
  persons: PayrollTeam['fx']['persons'];
  periods: { aug: string; sep: string; oct: string };
  runs: { aug: string; sep: string; supp: string };
  holdId: string;
}

export const actorOf = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });

const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(database().db, actor, work);

/** Runs the compute job once, as the worker would. */
export async function computeQueued(): Promise<void> {
  const result = await runComputeSweep(database().db, { now: current });
  if (result.failed > 0) throw new Error('A queued payroll run failed to compute.');
}

async function approvalOf(entityType: string, entityId: string): Promise<string> {
  const [row] = await database()
    .db.select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(eq(approvalRequests.entityType, entityType), eq(approvalRequests.entityId, entityId)),
    )
    .orderBy(desc(approvalRequests.createdAt));
  return row!.id;
}

async function decide(actor: Actor, entityType: string, entityId: string): Promise<void> {
  const id = await approvalOf(entityType, entityId);
  await as(actor, (s) => approveRequest(s, id, { comment: null }, { now: current }));
}

/**
 * The story the screens are shot on, made through the services the way the product makes it: a team
 * of seven invented people with approved pay, a pay group, August and September 2026 paid (August with a
 * person held for a missing bank account and an approved one-off, September with loss of pay found late
 * and the changes looked at), October's attendance closed, and a September supplementary run in draft
 * that releases the held pay and has one adjustment waiting for approval. The story's test then runs October.
 */
export async function createPayrollStory(logins: StoryLogins): Promise<StoryIds> {
  const t = await handle();
  const [preparer, verifier, approver, payer] = await Promise.all([
    actorOf(logins.preparer),
    actorOf(logins.verifier),
    actorOf(logins.approver),
    actorOf(logins.payer),
  ]);
  setNow(at('2026-09-28'));
  const team = await createPayrollTeam(t, { prefix: PREFIX, joinerStart: '2026-08-10' });
  await addTeamKyc(t, team, { prefix: PREFIX, noBank: ['dev'] });
  const spot = (await as(preparer, (s) => listAdjustmentTypes(s))).find(
    (x) => x.key === 'spot_award',
  )!.id;
  const { persons } = team.fx;

  // August: closed attendance, the run with a hold and an adjustment, through every stage, paid.
  const aug = await closeAttendancePeriod(t, team, {
    from: '2026-07-26',
    to: '2026-08-25',
    absences: [{ person: 'asha', date: '2026-08-12' }],
    overtime: [{ person: 'bala', date: '2026-08-13', out: '19:30' }],
    holidays: ['2026-08-15'],
    now: current,
  });
  const augRun = await as(preparer, (s) =>
    createRun(
      s,
      { payGroupId: team.payGroupId, kind: 'regular', month: MONTHS.aug },
      { now: current },
    ),
  );
  const adjustment = await as(preparer, (s) =>
    requestAdjustment(s, {
      runId: augRun.id,
      personId: persons.bala,
      typeId: spot,
      amount: '500000',
      reason: 'Spot award for the commissioning.',
    }),
  );
  await decide(approver, 'payroll.adjustment', adjustment.id);
  const hold = await as(preparer, (s) =>
    requestHold(s, {
      runId: augRun.id,
      personId: persons.dev,
      reason: 'Bank account awaited from the employee.',
    }),
  );
  await decide(approver, 'payroll.hold', hold.id);
  await finish(preparer, verifier, approver, payer, augRun.id, '2026-08-31');

  // September: loss of pay found after August closed, the month's own absence, the changes looked at.
  setNow(at('2026-09-10'));
  const late = await as(team.hr, (s) =>
    requestLateLossOfPay(
      s,
      {
        personId: persons.bala,
        workDate: '2026-08-18',
        milliDays: 1000,
        reason: 'Absence found after payroll.',
      },
      { now: current },
    ),
  );
  await decide(approver, 'period_close.adjustment', late.id);
  setNow(at('2026-09-28'));
  const sep = await closeAttendancePeriod(t, team, {
    from: '2026-08-26',
    to: '2026-09-25',
    absences: [{ person: 'bala', date: '2026-09-02' }],
    now: current,
  });
  await as(team.hr, (s) =>
    proposeBankAccount(s, persons.dev, {
      accountHolderName: team.fx.names.dev,
      bankName: 'Demo Bank',
      ifsc: 'DEMO0000001',
      accountType: 'savings',
      accountNumber: '500009900099',
      effectiveFrom: '2026-01-01',
    }),
  );
  setNow(at('2026-10-01'));
  const sepRun = await as(preparer, (s) =>
    createRun(
      s,
      { payGroupId: team.payGroupId, kind: 'regular', month: MONTHS.sep },
      { now: current },
    ),
  );
  await finish(preparer, verifier, approver, payer, sepRun.id, '2026-09-30', true);

  // October's attendance closes (the story's own run is made on screen).
  setNow(NOW);
  const oct = await closeAttendancePeriod(t, team, {
    from: '2026-09-26',
    to: '2026-10-25',
    holidays: ['2026-10-02'],
    now: current,
  });

  // A September supplementary run in draft: the held pay released, one adjustment still waiting.
  const supp = await as(preparer, (s) =>
    createRun(
      s,
      {
        payGroupId: team.payGroupId,
        kind: 'supplementary',
        month: MONTHS.sep,
        label: 'Released hold and late award',
        payDate: '2026-10-28',
      },
      { now: current },
    ),
  );
  await as(preparer, (s) => selectRelease(s, { runId: supp.id, holdId: hold.id }));
  await as(preparer, (s) => addOneOffPeople(s, { runId: supp.id, personIds: [persons.chetan] }));
  await as(preparer, (s) =>
    requestAdjustment(s, {
      runId: supp.id,
      personId: persons.chetan,
      typeId: spot,
      amount: '300000',
      reason: 'Award approved after September closed.',
    }),
  );
  return {
    entityId: team.fx.entityId,
    payGroupId: team.payGroupId,
    persons,
    periods: { aug, sep, oct },
    runs: { aug: augRun.id, sep: sepRun.id, supp: supp.id },
    holdId: hold.id,
  };
}

/** Computes, sends, verifies (marking the flagged), approves, locks and pays a run through the services. */
async function finish(
  preparer: Actor,
  verifier: Actor,
  approver: Actor,
  payer: Actor,
  runId: string,
  paidOn: string,
  reviewFlagged = false,
) {
  await as(preparer, (s) => queueCompute(s, { runId }, { now: current }));
  await computeQueued();
  await as(preparer, (s) => sendForVerification(s, { runId }));
  if (reviewFlagged) {
    const variance = await as(verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
  }
  await as(verifier, (s) => verifyRun(s, { runId }));
  await as(approver, (s) => approveRun(s, { runId }));
  await as(preparer, (s) => lockRun(s, { runId }));
  await as(payer, (s) =>
    recordPayment(
      s,
      { runId, paidOn, bankReference: `UTR-DEMO-${runId.slice(0, 6).toUpperCase()}` },
      { now: current },
    ),
  );
}

/** The people of a run as the preparer reads them (for assertions). */
export async function peopleOf(userId: string, runId: string) {
  return as(await actorOf(userId), (s) => listRunPeople(s, { runId }));
}

export function authDir(file: string): void {
  if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
}
