import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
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
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  approveRun,
  createRun,
  lockRun,
  queueCompute,
  recordPayment,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  removePayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import {
  SAMPLE_MARK,
  addBill,
  askReaderOn,
  createStandInReader,
  readerSwitchedOn,
  runBillReadSweep,
  switchReaderOff,
  completeBillUpload,
  storedUpload,
  createClaim,
  decideLine,
  finishVerification,
  paySeparately,
  recordOriginals,
  renderQueuedVouchers,
  requestBillUpload,
  sendClaimBack,
  setExpensesClockOverride,
  submitClaim,
  type BillInput,
  stampPng,
} from '@solarhr/module-expenses';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';
import { EXPENSES_CLOCK_FILE, IDS_FILE, NOW, PREFIX, SUFFIX, TODAY } from './env';
import { pinClockFile, restoreClockFile } from '../shared/clock-files';

/*
 * Database access for the expenses browser tests only (the e2e database, never production).
 * Everything this package creates sits under a prefix of its own (the legal entity `WPE`, its seats
 * `WPE-…`, people and logins named `… Demo-Exp`) and is found again by id, so removing it never
 * touches another package's rows. The server reads its clocks from files; the test process uses the
 * same instant for everything it does through the services.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeExpensesDb(): Promise<void> {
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

let current = new Date(NOW);
/** Moves the clocks of the test process (expenses, attendance, leave, period close, payroll) to one instant. */
export function setNow(iso: string): void {
  current = new Date(iso);
  for (const set of [
    setClockOverride,
    setLeaveClockOverride,
    setPeriodCloseClockOverride,
    setPayrollRunClockOverride,
    setExpensesClockOverride,
  ])
    set(() => current);
}
setNow(NOW);
const at = (date: string, hhmm = '10:00') =>
  new Date(zonedMs(date, hhmm, 'Asia/Kolkata')).toISOString();

/** Where the clock files' records are kept (the group's own git-ignored folder). */
const CLOCKS_DIR = join(import.meta.dirname, '.auth');
const CLOCK_FILES = [EXPENSES_CLOCK_FILE, PAYROLL_CLOCK_FILE] as const;

/** Fixes the server's clocks (expenses and payroll) on the story's instant, remembering what each held. */
export function pinServerClocks(): void {
  for (const file of CLOCK_FILES) pinClockFile(file, CLOCKS_DIR, NOW);
}

/** Puts both clock files back exactly as found (removed when there was none). */
export function restoreServerClocks(): void {
  for (const file of CLOCK_FILES) restoreClockFile(file, CLOCKS_DIR);
}

/** Permissions, workflows, policies and the demo categories (other packages' tests can reset the rules). All idempotent. */
export function restoreSeeds(): void {
  for (const pkg of [
    '@solarhr/module-attendance',
    '@solarhr/module-period-close',
    '@solarhr/module-compensation',
    '@solarhr/module-payroll-run',
    '@solarhr/module-expenses',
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
  chetan: string;
  lead: string;
  verifier: string;
  finance: string;
  payer: string;
  hr: string;
  preparer: string;
  runVerifier: string;
}

/** What the screens and the story refer to. */
export interface StoryIds {
  entityId: string;
  payGroupId: string;
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
  logins: StoryLogins;
  claims: {
    paidBala: string;
    paidChetan: string;
    waiting: string;
    awaitingManager: string;
    sentBack: string;
    draft: string;
    approved: string;
  };
  periodAug: string;
}

export async function removeExpensesData(): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  const [entity] = await sql<{ id: string }>(
    `select id from legal_entities where org_id = $1 and code = $2`,
    [org, PREFIX],
  );
  if (entity) {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query('set local session_replication_role = replica');
      const claims = `select id from expense_claims where legal_entity_id = $1`;
      const bills = `select id from expense_bills where claim_id in (${claims})`;
      const docs = `select id from documents where (owner_entity_type = 'expenses.bill' and owner_entity_id in (${bills})) or (owner_entity_type = 'expenses.voucher' and owner_entity_id in (${claims}))`;
      const requests = `select id from approval_requests where entity_id in (${claims})`;
      for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
        await c.query(`delete from ${table} where request_id in (${requests})`, [entity.id]);
      }
      await c.query(`delete from approval_requests where entity_id in (${claims})`, [entity.id]);
      await c
        .query(
          `delete from document_upload_intents where owner_entity_type in ('expenses.bill', 'expenses.voucher') and legal_entity_id = $1`,
          [entity.id],
        )
        .catch(() => undefined);
      await c.query(`delete from document_versions where document_id in (${docs})`, [entity.id]);
      await c.query(`delete from documents where id in (${docs})`, [entity.id]);
      for (const table of [
        'expense_claim_events',
        'expense_payments',
        'expense_payroll_links',
        'expense_vouchers',
        'expense_bills',
      ]) {
        await c.query(`delete from ${table} where claim_id in (${claims})`, [entity.id]);
      }
      await c.query(`delete from expense_payment_batches where legal_entity_id = $1`, [entity.id]);
      await c.query(`delete from expense_claims where legal_entity_id = $1`, [entity.id]);
      await c.query(
        `delete from number_sequences where legal_entity_id = $1 and kind = 'expense_claim'`,
        [entity.id],
      );
      await c.query('commit');
    } catch (error) {
      await c.query('rollback');
      throw error;
    } finally {
      c.release();
    }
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

/** A small, plain PNG of a receipt-like page (grey sheet, dark text lines): the same bytes every time. */
export function billPng(seed = 0): Buffer {
  const w = 240;
  const h = 360;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0xf2);
  for (let y = 0; y < h; y += 1) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x += 1) {
      const line =
        y > 30 && y < 330 && (y - 30) % 18 < 6 && x > 24 && x < 216 - ((y * 7 + seed * 13) % 90);
      const rule = y === 20 || y === 340;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      const v = line || rule ? 0x2a : 0xf2;
      raw[o] = v;
      raw[o + 1] = v;
      raw[o + 2] = v;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Attaches a file to a bill the way the browser does: signed PUT, then complete. */
export async function attach(
  actor: Actor,
  billId: string,
  picture: Buffer = billPng(),
): Promise<void> {
  // A file of its own for every bill: one picture on two bills is a bill claimed twice.
  const bytes = stampPng(picture, billId);
  const ticket = await as(actor, (s) =>
    requestBillUpload(s, billId, {
      fileName: 'bill.png',
      mediaType: 'image/png',
      sizeBytes: bytes.length,
    }),
  );
  const response = await fetch(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`Bill upload failed (${response.status}).`);
  storedUpload(await as(actor, (s) => completeBillUpload(s, billId, ticket.intentId)));
}

const bill = (over: Partial<BillInput>): BillInput => ({
  billDate: '2026-09-21',
  categoryCode: 'LOCAL_TRAVEL',
  vendor: 'Demo Cabs',
  description: 'Cab to the site',
  amountPaise: 120_000n,
  ...over,
});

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
export async function decide(
  actor: Actor,
  claimId: string,
  entityType = 'expenses.claim',
): Promise<void> {
  const id = await approvalOf(entityType, claimId);
  await as(actor, (s) => approveRequest(s, id, { comment: null }, { now: current }));
}

async function file(
  actor: Actor,
  purpose: string,
  bills: BillInput[],
  seed: number,
  files = true,
  submit = true,
) {
  const claim = await as(actor, (s) => createClaim(s, { purpose }));
  let n = seed;
  for (const input of bills) {
    const view = await as(actor, (s) => addBill(s, claim.id, input));
    if (files && !(input.categoryCode === 'LOCAL_TRAVEL' && input.amountPaise < 20_000n))
      await attach(actor, view.id, billPng(n++));
  }
  if (submit) await as(actor, (s) => submitClaim(s, claim.id, { now: current }));
  return claim.id;
}

/** Checks every line of a claim as accepted and finishes the verification. */
async function verifyAll(verifier: Actor, claimId: string) {
  const rows = await sql<{ id: string }>(
    `select id from expense_bills where claim_id = $1 order by line_no`,
    [claimId],
  );
  for (const r of rows) await as(verifier, (s) => decideLine(s, r.id, { decision: 'accept' }));
  await as(verifier, (s) => finishVerification(s, claimId, { now: current }));
}

/**
 * The story the screens are shot on, made through the services the way the product makes it: a team
 * of invented people in a legal entity of their own, August's attendance closed (for the payroll run
 * the story pays a claim in), and claims at every stage: two paid, one waiting at the desk, one with
 * the manager, one sent back, one approved waiting for payment and one draft with a line over its limit.
 */
export async function createExpensesStory(logins: StoryLogins): Promise<StoryIds> {
  const t = await handle();
  const { pool } = database();
  setNow(NOW);
  const team = await createPayrollTeam(t, { prefix: PREFIX, joinerStart: '2026-08-10' });
  // The PAN carries the prefix's first letter and the bank account its length: both differ from the payroll story's, whose team can still be there (it is removed at the end of the run).
  await addTeamKyc(t, team, { prefix: 'XPEE' });
  const { persons } = team.fx;
  setNow(at('2026-09-28'));
  const periodAug = await closeAttendancePeriod(t, team, {
    from: '2026-07-26',
    to: '2026-08-25',
    holidays: ['2026-08-15'],
    now: current,
  });
  setNow(NOW);
  // Only now are the people linked to the story's own logins: the team's managers signed the period off as themselves.
  await pool.query(
    `update people set full_name = replace(full_name, 'Demo-Close', $2) where id = any($1::uuid[])`,
    [Object.values(persons), SUFFIX],
  );
  for (const key of ['lead', 'asha', 'bala', 'chetan'] as const) {
    await pool.query(`update people set user_id = $1 where id = $2`, [logins[key], persons[key]]);
  }
  const [asha, bala, chetan, lead, verifier, finance, payer] = await Promise.all(
    (['asha', 'bala', 'chetan', 'lead', 'verifier', 'finance', 'payer'] as const).map((k) =>
      actorOf(logins[k]),
    ),
  );

  // Paid before: Bala's fuel and stationery, paid by bank transfer; Chetan's August trip, paid with the same batch.
  const paidBala = await file(
    bala!,
    'Fuel for the site run',
    [
      bill({
        billDate: '2026-09-15',
        categoryCode: 'FUEL',
        vendor: 'Demo Fuels',
        description: 'Diesel for the vehicle',
        amountPaise: 200_000n,
      }),
      bill({
        billDate: '2026-09-16',
        categoryCode: 'OFFICE',
        vendor: 'Demo Stationers',
        description: 'Site register',
        amountPaise: 30_000n,
      }),
    ],
    1,
  );
  await verifyAll(verifier!, paidBala);
  await decide(lead!, paidBala);
  const paidChetan = await file(
    chetan!,
    'Training trip in August',
    [
      bill({
        billDate: '2026-08-18',
        categoryCode: 'LODGING',
        vendor: 'Demo Lodge',
        description: 'Two nights',
        amountPaise: 450_000n,
      }),
      bill({
        billDate: '2026-08-19',
        categoryCode: 'MEALS',
        vendor: 'Demo Cafe',
        description: 'Meals during the trip',
        amountPaise: 80_000n,
      }),
    ],
    5,
  );
  await verifyAll(verifier!, paidChetan);
  await decide(lead!, paidChetan);
  // ₹5,300 is over the policy's finance threshold: finance approves after the manager.
  await decide(finance!, paidChetan);
  for (const id of [paidBala, paidChetan])
    await as(payer!, (s) => recordOriginals(s, id, { receivedOn: TODAY }));
  await as(payer!, (s) =>
    paySeparately(
      s,
      {
        claimIds: [paidChetan],
        paidOn: '2026-08-31',
        mode: 'bank_transfer',
        reference: 'UTR-DEMO-EXP-0001',
      },
      { now: current },
    ),
  );
  await as(payer!, (s) =>
    paySeparately(
      s,
      { claimIds: [paidBala], paidOn: TODAY, mode: 'upi', reference: 'UPI-DEMO-EXP-0002' },
      { now: current },
    ),
  );

  // Waiting at the desk (Asha), with the manager (Bala), sent back (Asha), approved and waiting for payment (Bala), a draft (Asha).
  const waiting = await file(
    asha!,
    'Cab to the client office',
    [bill({ billDate: '2026-09-24', amountPaise: 40_000n })],
    9,
  );
  const awaitingManager = await file(
    bala!,
    'Team lunch after commissioning',
    [
      bill({
        billDate: '2026-09-25',
        categoryCode: 'MEALS',
        vendor: 'Demo Cafe',
        description: 'Lunch for the crew',
        amountPaise: 70_000n,
      }),
    ],
    11,
  );
  await verifyAll(verifier!, awaitingManager);
  const sentBack = await file(
    asha!,
    'Meal during the site visit',
    [
      bill({
        billDate: '2026-09-25',
        categoryCode: 'MEALS',
        vendor: 'Demo Cafe',
        description: 'Lunch at the site',
        amountPaise: 30_000n,
      }),
    ],
    12,
  );
  await as(verifier!, (s) =>
    sendClaimBack(s, sentBack, 'Please add the bill number to the meal bill.'),
  );
  const approved = await file(
    bala!,
    'Local travel for the survey',
    [
      bill({
        billDate: '2026-09-26',
        vendor: 'Demo Cabs',
        description: 'Cab to the survey site',
        amountPaise: 90_000n,
      }),
      bill({
        billDate: '2026-09-26',
        categoryCode: 'MEALS',
        vendor: 'Demo Cafe',
        description: 'Lunch during the survey',
        amountPaise: 50_000n,
      }),
    ],
    13,
  );
  await verifyAll(verifier!, approved);
  await decide(lead!, approved);
  const draft = await file(
    asha!,
    'Site visit: draft',
    [
      bill({
        billDate: '2026-09-26',
        categoryCode: 'MEALS',
        vendor: 'Demo Cafe',
        description: 'Team lunch at the site',
        amountPaise: 145_000n,
      }),
      bill({
        billDate: '2026-09-26',
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cab back to the office',
        amountPaise: 90_000n,
      }),
    ],
    15,
    false,
    false,
  );
  return {
    entityId: team.fx.entityId,
    payGroupId: team.payGroupId,
    persons,
    logins,
    claims: { paidBala, paidChetan, waiting, awaitingManager, sentBack, draft, approved },
    periodAug,
  };
}

/** What the voucher job does in the worker: makes every queued voucher (the e2e has no worker running). */
export async function makeQueuedVouchers(): Promise<void> {
  const renderer = createChromiumPdfRenderer();
  try {
    const result = await renderQueuedVouchers(database().db, await orgId(), { renderer });
    if (result.failed > 0) throw new Error('A voucher failed to render.');
  } finally {
    await renderer.close();
  }
}

/** The August 2026 payroll run, through every stage by different people, the way the payroll screens do it. */
export async function runAugustPayroll(ids: StoryIds): Promise<string> {
  const preparer = await actorOf(ids.logins.preparer);
  const runVerifier = await actorOf(ids.logins.runVerifier);
  const approver = await actorOf(ids.logins.hr);
  const payer = await actorOf(ids.logins.payer);
  setNow(NOW);
  const run = await as(preparer, (s) =>
    createRun(
      s,
      { payGroupId: ids.payGroupId, kind: 'regular', month: '2026-08' },
      { now: current },
    ),
  );
  await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: current }));
  const swept = await runComputeSweep(database().db, { now: current });
  if (swept.failed > 0) throw new Error('The payroll run failed to compute.');
  await as(preparer, (s) => sendForVerification(s, { runId: run.id }));
  await as(runVerifier, (s) => verifyRun(s, { runId: run.id }));
  await as(approver, (s) => approveRun(s, { runId: run.id }));
  await as(preparer, (s) => lockRun(s, { runId: run.id }));
  await as(payer, (s) =>
    recordPayment(
      s,
      { runId: run.id, paidOn: '2026-08-31', bankReference: 'UTR-DEMO-EXP-RUN' },
      { now: current },
    ),
  );
  return run.id;
}

export function readIds(): StoryIds {
  return JSON.parse(readFileSync(IDS_FILE, 'utf8')) as StoryIds;
}

// ── bills read from their photos (row 41) ───────────────────────────────────────────────────────

/** Reading is asked for by HR and approved by the administrator, as on a real site. */
export async function switchReadingOn(hrUserId: string): Promise<void> {
  const hr = await actorOf(hrUserId);
  if (await as(hr, (s) => readerSwitchedOn(s.tx, s.actor.orgId))) return;
  const admin = await (await handle()).actor('admin');
  const asked = await as(hr, (s) => askReaderOn(s));
  await as(admin, (s) =>
    approveRequest(s, asked.approvalRequestId, { comment: null }, { now: current }),
  );
}

/** Left off, as every other test expects it. */
export async function switchReadingOff(hrUserId: string): Promise<void> {
  const hr = await actorOf(hrUserId);
  if (!(await as(hr, (s) => readerSwitchedOn(s.tx, s.actor.orgId)))) return;
  await as(hr, (s) => switchReaderOff(s));
}

export async function emptyClaim(userId: string, purpose: string): Promise<string> {
  const actor = await actorOf(userId);
  return (await as(actor, (s) => createClaim(s, { purpose }))).id;
}

/** A picture of one of the stand-in's invented bills, a file of its own each time. */
export const samplePhoto = (name: string): Buffer =>
  stampPng(billPng(91), `${SAMPLE_MARK}${name} ${randomBytes(8).toString('hex')}`);

/** What the worker does for queued photos, with the stand-in: nothing leaves this machine. */
export async function readQueuedBills(): Promise<void> {
  await runBillReadSweep(database().db, {
    reader: createStandInReader({ date: '2026-09-21' }),
    now: () => current,
  });
}
