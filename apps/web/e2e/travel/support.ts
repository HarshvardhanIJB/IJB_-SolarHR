import { execFileSync } from 'node:child_process';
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
import { createDb, roles, users } from '@solarhr/db';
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
  confirmSettlement,
  markTravelled,
  recordAdvance,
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

let client: ReturnType<typeof createDb> | undefined;
function database() {
  client ??= createDb(getEnv().DATABASE_URL, { max: 3 });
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
  // The PAN carries the prefix's first letter and the bank account its length: both differ from the other stories'.
  await addTeamKyc(t, team, { prefix: 'XTRV' });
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
        reference: `UTR-E2E-${trip.id.slice(0, 4)}`,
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
): Promise<void> {
  const who = await actorOf(ids.logins[traveller]);
  await as(who, (s) => submitActuals(s, tripId, { now: current }));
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
