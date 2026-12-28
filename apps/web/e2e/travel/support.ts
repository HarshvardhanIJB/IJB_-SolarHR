import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  businessDate,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { eq } from '@solarhr/db/orm';
import { roles, users } from '@solarhr/db';
import { createTestClient } from '@solarhr/db/testing';
import { zonedMs } from '@solarhr/module-attendance/client';
import { decideLine, finishVerification, setExpensesClockOverride } from '@solarhr/module-expenses';
import {
  addTeamKyc,
  createPayrollTeam,
  removePayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import {
  addActualBill,
  cancelTrip,
  chooseRecovery,
  confirmSettlement,
  markTravelled,
  recordAdvance,
  recordSettlementPayment,
  recoverWithRun,
  saveTrip,
  setTravelClockOverride,
  submitActuals,
  submitTrip,
  type FactsInput,
  type TripInput,
} from '@solarhr/module-travel';
import { EXPENSES_CLOCK_FILE } from '../expenses/env';
import { attach, billPng, decide } from '../expenses/support';
import { pinClockFile, restoreClockFile } from '../shared/clock-files';
import { IDS_FILE, NOW, PREFIX, SUFFIX, TRAVEL_CLOCK_FILE } from './env';

/*
 * Database access for the travel browser tests only (the e2e database, never production). Everything
 * this package creates sits under a prefix of its own (the legal entity `WPV`, its seats, people and
 * logins named `… Demo-Trv`) and is found again by id, so removing it never touches another package's
 * rows. The server reads its clocks from files; the test process uses the same instant through the
 * services, and moves both when the story moves on a day.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeTravelDb(): Promise<void> {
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
function setProcessClock(iso: string): void {
  current = new Date(iso);
  setExpensesClockOverride(() => current);
  setTravelClockOverride(() => current);
}
setProcessClock(NOW);
export const at = (date: string, hhmm = '10:00') =>
  new Date(zonedMs(date, hhmm, 'Asia/Kolkata')).toISOString();

const CLOCKS_DIR = join(import.meta.dirname, '.auth');
const CLOCK_FILES = [TRAVEL_CLOCK_FILE, EXPENSES_CLOCK_FILE] as const;

/** Moves the clocks of the server and of this process to one instant (remembering what the files held first). */
export function moveClock(iso: string): void {
  setProcessClock(iso);
  for (const file of CLOCK_FILES) pinClockFile(file, CLOCKS_DIR, iso);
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
    '@solarhr/module-travel',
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
  lead: string;
  verifier: string;
  finance: string;
  payer: string;
}

export interface StoryIds {
  entityId: string;
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
  logins: StoryLogins;
}

/**
 * Removes the trips of a legal entity or of one person with everything that hangs off them: their
 * claims of actuals (and any other claim), bill files, approvals and payroll links.
 */
async function removeTripRows(
  column: 'legal_entity_id' | 'person_id',
  value: string,
): Promise<void> {
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const trips = `select id from travel_trips where ${column} = $1`;
    const claims = `select id from expense_claims where ${column} = $1`;
    const bills = `select id from expense_bills where claim_id in (${claims})`;
    const docs = `select id from documents where owner_entity_type = 'expenses.bill' and owner_entity_id in (${bills})`;
    const requests = `select id from approval_requests where entity_id in (${trips}) or entity_id in (${claims})`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(`delete from ${table} where request_id in (${requests})`, [value]);
    }
    await c.query(
      `delete from approval_requests where entity_id in (${trips}) or entity_id in (${claims})`,
      [value],
    );
    await c.query(`delete from document_versions where document_id in (${docs})`, [value]);
    await c.query(`delete from documents where id in (${docs})`, [value]);
    for (const table of [
      'travel_payroll_links',
      'travel_settlement_lines',
      'travel_settlements',
      'travel_payments',
      'travel_bill_facts',
      'travel_events',
      'travel_legs',
    ]) {
      await c.query(`delete from ${table} where trip_id in (${trips})`, [value]);
    }
    for (const table of ['expense_claim_events', 'expense_payments', 'expense_bills']) {
      await c.query(`delete from ${table} where claim_id in (${claims})`, [value]);
    }
    await c.query(`delete from expense_claims where ${column} = $1`, [value]);
    await c.query(`delete from travel_trips where ${column} = $1`, [value]);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/**
 * A flow starts from a traveller with no trips and no claims, so an attempt that is repeated meets
 * nothing of the one before (a claim left behind would count towards the day's limits).
 */
export async function removeTripsOf(ids: StoryIds, traveller: 'asha' | 'bala'): Promise<void> {
  await removeTripRows('person_id', ids.persons[traveller]);
}

export async function removeTravelData(): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  const [entity] = await sql<{ id: string }>(
    `select id from legal_entities where org_id = $1 and code = $2`,
    [org, PREFIX],
  );
  if (entity) {
    await removeTripRows('legal_entity_id', entity.id);
    await pool
      .query(
        `delete from document_upload_intents where owner_entity_type = 'expenses.bill' and legal_entity_id = $1`,
        [entity.id],
      )
      .catch(() => undefined);
    await pool.query(
      `delete from number_sequences where legal_entity_id = $1 and kind in ('expense_claim', 'travel_trip')`,
      [entity.id],
    );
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

/** A team of invented people in a legal entity of their own, the story's logins linked to three of them. */
export async function createTravelStory(logins: StoryLogins): Promise<StoryIds> {
  const t = await handle();
  const { pool } = database();
  moveClock(NOW);
  const team = await createPayrollTeam(t, { prefix: PREFIX, joinerStart: '2026-08-10' });
  // The PAN carries the prefix's first letter and the bank account its length, and neither may repeat one a
  // story that runs before this one left in the database: payroll is W with 3 letters, expenses X with 4,
  // so travel is Y with 5.
  await addTeamKyc(t, team, { prefix: 'YTRAV' });
  const { persons } = team.fx;
  await pool.query(
    `update people set full_name = replace(full_name, 'Demo-Close', $2) where id = any($1::uuid[])`,
    [Object.values(persons), SUFFIX],
  );
  for (const key of ['lead', 'asha', 'bala'] as const) {
    await pool.query(`update people set user_id = $1 where id = $2`, [logins[key], persons[key]]);
  }
  return { entityId: team.fx.entityId, persons, logins };
}

export function readIds(): StoryIds {
  return JSON.parse(readFileSync(IDS_FILE, 'utf8')) as StoryIds;
}

// ---------------------------------------------------------------------------------------------
// Steps the screens do not show again, taken through the services as the people who take them.

export const rupees = (n: number): bigint => BigInt(n) * 100n;

/** The route of the story: Pune to Jaipur and back, in a train sleeper, within the grade's entitlement. */
export function jaipurTrip(over: Partial<TripInput> = {}): TripInput {
  return {
    purpose: 'Commissioning visit to the Jaipur rooftop site',
    visitKind: 'site',
    legs: [
      {
        fromCity: 'Pune',
        toCity: 'Jaipur',
        departOn: '2026-10-05',
        mode: 'train',
        travelClass: 'sleeper',
        isReturn: false,
        fareEstimatePaise: rupees(1800),
        hotelPerNightPaise: rupees(1900),
      },
      {
        fromCity: 'Jaipur',
        toCity: 'Pune',
        departOn: '2026-10-08',
        mode: 'train',
        travelClass: 'sleeper',
        isReturn: true,
        fareEstimatePaise: rupees(1800),
        hotelPerNightPaise: 0n,
      },
    ],
    advanceRequestedPaise: rupees(9000),
    ...over,
  };
}

/** The traveller's own trip, asked for, approved by the manager and its advance paid (all through the services). */
export async function approvedTripWithAdvance(
  ids: StoryIds,
  traveller: 'asha' | 'bala',
  input: TripInput,
  advance: bigint,
  reference = 'UTR-E2E-ADVANCE',
): Promise<string> {
  const who = await actorOf(ids.logins[traveller]);
  const trip = await as(who, (s) => saveTrip(s, null, input));
  await as(who, (s) => submitTrip(s, trip.id, { now: current }));
  await decide(await actorOf(ids.logins.lead), trip.id, 'travel.trip');
  if (advance > 0n) {
    await as(await actorOf(ids.logins.payer), (s) =>
      recordAdvance(s, trip.id, {
        amountPaise: advance,
        paidOn: businessDate('Asia/Kolkata', current),
        mode: 'bank_transfer',
        reference,
      }),
    );
  }
  return trip.id;
}

export async function travelled(
  ids: StoryIds,
  traveller: 'asha' | 'bala',
  tripId: string,
  startOn: string,
  returnOn: string,
): Promise<void> {
  const who = await actorOf(ids.logins[traveller]);
  await as(who, (s) => markTravelled(s, tripId, { startOn, returnOn }, { now: current }));
}

/** A bill of the actuals, with its file, entered as the traveller. */
export async function actualBill(
  ids: StoryIds,
  traveller: 'asha' | 'bala',
  tripId: string,
  bill: { category: string; vendor: string; what: string; date: string; amount: bigint },
  facts: FactsInput,
  seed = 1,
): Promise<void> {
  const who = await actorOf(ids.logins[traveller]);
  const view = await as(who, (s) =>
    addActualBill(
      s,
      tripId,
      {
        billDate: bill.date,
        categoryCode: bill.category,
        vendor: bill.vendor,
        description: bill.what,
        amountPaise: bill.amount,
      },
      facts,
    ),
  );
  await attach(who, view.id, billPng(seed));
}

export async function handInActuals(
  ids: StoryIds,
  traveller: 'asha' | 'bala',
  tripId: string,
  reason?: string,
): Promise<void> {
  const who = await actorOf(ids.logins[traveller]);
  await as(who, (s) => submitActuals(s, tripId, { reason }, { now: current }));
}

/** Finance chooses to recover what a confirmed settlement leaves owed through salary. */
export async function recoverBySalary(ids: StoryIds, tripId: string): Promise<void> {
  await as(await actorOf(ids.logins.payer), (s) => chooseRecovery(s, tripId, 'salary'));
}

/** The claim of actuals goes through the expense desk and approval like any other. */
export async function approveActuals(
  ids: StoryIds,
  tripId: string,
  options: { finance: boolean },
): Promise<void> {
  const [claim] = await sql<{ id: string }>(`select id from expense_claims where trip_id = $1`, [
    tripId,
  ]);
  const verifier = await actorOf(ids.logins.verifier);
  const bills = await sql<{ id: string }>(
    `select id from expense_bills where claim_id = $1 order by line_no`,
    [claim!.id],
  );
  for (const b of bills) await as(verifier, (s) => decideLine(s, b.id, { decision: 'accept' }));
  await as(verifier, (s) => finishVerification(s, claim!.id, { now: current }));
  await decide(await actorOf(ids.logins.lead), claim!.id);
  if (options.finance) await decide(await actorOf(ids.logins.finance), claim!.id);
}

export async function confirm(ids: StoryIds, tripId: string): Promise<void> {
  await as(await actorOf(ids.logins.payer), (s) => confirmSettlement(s, tripId, { now: current }));
}

export async function cancel(
  ids: StoryIds,
  traveller: 'asha' | 'bala',
  tripId: string,
  reason: string,
): Promise<void> {
  const who = await actorOf(ids.logins[traveller]);
  await as(who, (s) => cancelTrip(s, tripId, { reason }, { now: current }));
}

// ---------------------------------------------------------------------------------------------
// The trips the screens are shot on: one at every stage, made through the services.

export interface ScreenTrips {
  draft: string;
  submitted: string;
  exception: string;
  toPay: string;
  advanced: string;
  entering: string;
  toConfirm: string;
  toPayBalance: string;
  toRecover: string;
  settled: string;
  /** Actuals above the estimate wait for the reporting manager. */
  waiting: string;
  /** Payroll took more than was owed: a refund is due. */
  refund: string;
  /** An advance older than the limit: finance may act for the traveller. */
  stale: string;
}

/** A trip to Jaipur and back on the days given, within the entitlement. */
function between(out: string, back: string, purpose: string, advance: bigint): TripInput {
  const base = jaipurTrip();
  return {
    ...base,
    purpose,
    advanceRequestedPaise: advance,
    legs: base.legs.map((leg) => ({ ...leg, departOn: leg.isReturn ? back : out })),
  };
}

async function request(
  ids: StoryIds,
  input: TripInput,
  options: { submit: boolean },
): Promise<string> {
  const who = await actorOf(ids.logins.asha);
  const trip = await as(who, (s) => saveTrip(s, null, input));
  if (options.submit) await as(who, (s) => submitTrip(s, trip.id, { now: current }));
  return trip.id;
}

/** The fares both ways and two hotel nights of a Jaipur trip that left on `out` and came back on `back`. */
async function jaipurBills(ids: StoryIds, tripId: string, out: string, back: string, seed: number) {
  const fare = { category: 'FARE', vendor: 'Demo Railways', amount: rupees(1700) };
  const train = { kind: 'fare' as const, mode: 'train', travelClass: 'sleeper' };
  await actualBill(
    ids,
    'asha',
    tripId,
    { ...fare, what: 'Pune to Jaipur, sleeper', date: out },
    train,
    seed,
  );
  await actualBill(
    ids,
    'asha',
    tripId,
    { ...fare, what: 'Jaipur to Pune, sleeper', date: back },
    train,
    seed + 1,
  );
  await actualBill(
    ids,
    'asha',
    tripId,
    {
      category: 'LODGING',
      vendor: 'Demo Lodge',
      what: 'Two nights in Jaipur',
      date: back,
      amount: rupees(4600),
    },
    { kind: 'stay', city: 'Jaipur', checkIn: out, checkOut: back },
    seed + 2,
  );
}

export async function createTravelScreens(ids: StoryIds): Promise<ScreenTrips> {
  // A trip whose advance went stale (a second traveller, so the first one's requests are not held up by it).
  moveClock(at('2026-08-20'));
  const stale = await approvedTripWithAdvance(
    ids,
    'bala',
    between('2026-08-24', '2026-08-26', 'Earthing test at Jaipur', rupees(3000)),
    rupees(3000),
    'UTR-DEMO-ADV-9',
  );
  // Trips that have been made: asked for early in September, travelled, and settled to different stages.
  moveClock(at('2026-09-01'));
  const made = async (out: string, back: string, purpose: string, advance: number, n: number) =>
    approvedTripWithAdvance(
      ids,
      'asha',
      between(out, back, purpose, rupees(advance)),
      rupees(advance),
      `UTR-DEMO-ADV-${n}`,
    );
  const entering = await made('2026-09-03', '2026-09-05', 'Array inspection at Jaipur', 6000, 1);
  const toConfirm = await made('2026-09-07', '2026-09-09', 'Client handover in Jaipur', 6000, 2);
  const toPayBalance = await made('2026-09-10', '2026-09-12', 'Inverter fault at Jaipur', 4000, 3);
  const toRecover = await made('2026-09-13', '2026-09-15', 'Site survey in Jaipur', 7000, 4);
  const settled = await made('2026-09-16', '2026-09-18', 'Meter commissioning in Jaipur', 4000, 5);
  const waiting = await made(
    '2026-09-17',
    '2026-09-19',
    'Plant visit with extra journeys',
    4000,
    7,
  );
  const refund = await made('2026-09-11', '2026-09-13', 'Panel check in Jaipur', 7000, 8);

  moveClock(at('2026-09-20'));
  for (const [tripId, out, back] of [
    [entering, '2026-09-03', '2026-09-05'],
    [toConfirm, '2026-09-07', '2026-09-09'],
    [toPayBalance, '2026-09-10', '2026-09-12'],
    [toRecover, '2026-09-13', '2026-09-15'],
    [settled, '2026-09-16', '2026-09-18'],
    [waiting, '2026-09-17', '2026-09-19'],
    [refund, '2026-09-11', '2026-09-13'],
  ] as const)
    await travelled(ids, 'asha', tripId, out, back);
  await jaipurBills(ids, entering, '2026-09-03', '2026-09-05', 11);
  await jaipurBills(ids, toConfirm, '2026-09-07', '2026-09-09', 21);
  await jaipurBills(ids, toPayBalance, '2026-09-10', '2026-09-12', 31);
  await actualBill(
    ids,
    'asha',
    toRecover,
    {
      category: 'FARE',
      vendor: 'Demo Railways',
      what: 'Pune to Jaipur, sleeper',
      date: '2026-09-13',
      amount: rupees(1700),
    },
    { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
    41,
  );
  await jaipurBills(ids, settled, '2026-09-16', '2026-09-18', 51);
  await jaipurBills(ids, waiting, '2026-09-17', '2026-09-19', 71);
  await actualBill(
    ids,
    'asha',
    waiting,
    {
      category: 'FARE',
      vendor: 'Demo Railways',
      what: 'Pune to Jaipur, sleeper, extra journey for the client',
      date: '2026-09-18',
      amount: rupees(4000),
    },
    { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
    74,
  );
  await actualBill(
    ids,
    'asha',
    refund,
    {
      category: 'FARE',
      vendor: 'Demo Railways',
      what: 'Pune to Jaipur, sleeper',
      date: '2026-09-11',
      amount: rupees(1500),
    },
    { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
    81,
  );
  for (const [tripId, finance] of [
    [toConfirm, true],
    [toPayBalance, true],
    [toRecover, false],
    [settled, true],
    [refund, false],
  ] as const) {
    await handInActuals(ids, 'asha', tripId);
    await approveActuals(ids, tripId, { finance });
  }
  // Above the estimate: the manager decides first (the reason is asked for, and then waits for the manager).
  await handInActuals(ids, 'asha', waiting, 'The client asked for one more journey to the site.');
  for (const tripId of [toPayBalance, toRecover, settled, refund]) await confirm(ids, tripId);
  // Bills 1,500 and the allowance of 3 days at 500 are 3,000: 4,000 of the 7,000 comes back, and payroll takes 10 more.
  await recoverBySalary(ids, refund);
  await payrollTook(ids, refund, rupees(4010), '2026-09-20');
  const payer = await actorOf(ids.logins.payer);
  const [balance] = await sql<{ balance_paise: string }>(
    `select balance_paise from travel_settlements where trip_id = $1`,
    [settled],
  );
  await as(payer, (s) =>
    recordSettlementPayment(
      s,
      settled,
      {
        kind: 'balance',
        amountPaise: BigInt(balance!.balance_paise),
        paidOn: '2026-09-20',
        mode: 'upi',
        reference: 'UPI-DEMO-BALANCE',
      },
      { now: current },
    ),
  );

  // Today: trips still ahead.
  moveClock(NOW);
  const submitted = await request(
    ids,
    between(
      '2026-10-05',
      '2026-10-08',
      'Commissioning visit to the Jaipur rooftop site',
      rupees(9000),
    ),
    { submit: true },
  );
  const air = jaipurTrip();
  const overEntitlement: TripInput = {
    ...air,
    purpose: 'Urgent client meeting in Delhi',
    advanceRequestedPaise: rupees(5000),
    exceptionReason: 'No train seat is free and the client moved the signing to Monday.',
    legs: air.legs.map((leg) => ({
      ...leg,
      fromCity: leg.isReturn ? 'Delhi' : 'Pune',
      toCity: leg.isReturn ? 'Pune' : 'Delhi',
      departOn: leg.isReturn ? '2026-10-14' : '2026-10-12',
      mode: 'air',
      travelClass: 'economy',
      fareEstimatePaise: rupees(5500),
      hotelPerNightPaise: leg.isReturn ? 0n : rupees(3200),
    })),
  };
  const exception = await request(ids, overEntitlement, { submit: true });
  const draft = await request(
    ids,
    { ...overEntitlement, purpose: 'Panel supplier visit in Delhi' },
    { submit: false },
  );
  const toPay = await request(
    ids,
    between('2026-10-19', '2026-10-21', 'Cable rework at the Jaipur site', rupees(5000)),
    { submit: true },
  );
  await decide(await actorOf(ids.logins.lead), toPay, 'travel.trip');
  const advanced = await approvedTripWithAdvance(
    ids,
    'asha',
    between('2026-09-28', '2026-09-30', 'Monsoon damage check at Jaipur', rupees(5000)),
    rupees(5000),
    'UTR-DEMO-ADV-6',
  );
  return {
    draft,
    submitted,
    exception,
    toPay,
    advanced,
    entering,
    toConfirm,
    toPayBalance,
    toRecover,
    settled,
    waiting,
    refund,
    stale,
  };
}

export function readScreenTrips(): ScreenTrips {
  return (JSON.parse(readFileSync(IDS_FILE, 'utf8')) as { screens: ScreenTrips }).screens;
}

/** Payroll deducted `takenPaise` for a trip in a run paid on `payDate` (what a paid run's hook records). */
export async function payrollTook(
  ids: StoryIds,
  tripId: string,
  takenPaise: bigint,
  payDate: string,
): Promise<void> {
  await as(await actorOf(ids.logins.payer), (s) =>
    recoverWithRun(s, tripId, { takenPaise, carriedPaise: 0n, runId: randomUUID(), payDate }),
  );
}
