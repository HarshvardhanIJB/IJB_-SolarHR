import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  approveRequest,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { proposeChange } from '@solarhr/module-org';
import { proposeBankAccount } from '@solarhr/module-people';
import { requestRegularisation, setClockOverride } from '@solarhr/module-attendance';
import { requestAcknowledgement } from '@solarhr/module-joining';
import { ensurePeriodClosePacks } from '@solarhr/module-period-close';
import {
  applyForLeave,
  listLeaveTypes,
  runAccrual,
  setLeaveClockOverride,
} from '@solarhr/module-leave';
import {
  createTeamFixture,
  removeTeamFixture,
  type TeamFixture,
} from '@solarhr/module-period-close/testing';
import { ATTENDANCE_CLOCK_FILE } from '../attendance/env';
import { LEAVE_CLOCK_FILE } from '../leave/env';
import { pinClockFile, restoreClockFile } from '../shared/clock-files';
import { closeJoiningDb, joinerFor, restoreJoiningData, runDates } from '../joining/support';
import { DAYS, IDS_FILE, NOW, PEOPLE, PREFIX, SUFFIX, TODAY } from './env';

/*
 * Database access for the home browser tests only (the e2e database, never production). Everything
 * this package creates sits under a prefix of its own (the legal entity `HMW`, its seats `HMW-…`,
 * people named `… Demo-Home`) and is found again by id, so removing it never touches another
 * package's rows. The server reads the attendance and leave clocks from files: the setup fixes both
 * on one instant and the cleanup puts them back.
 */

for (const set of [setClockOverride, setLeaveClockOverride]) set(() => new Date(NOW));

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}
export async function closeHomeDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}
export async function actorOf(userId: string): Promise<Actor> {
  return loadActor(database().db, { orgId: await orgId(), userId });
}
const asActor = async <R>(userId: string, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(database().db, await actorOf(userId), work);

/** Where the clock files' records are kept (the group's own git-ignored folder). */
const CLOCKS_DIR = join(import.meta.dirname, '.auth');

/** Fixes the attendance and leave clocks on the story's instant, remembering what each held. */
export function pinClocks(): void {
  for (const file of [ATTENDANCE_CLOCK_FILE, LEAVE_CLOCK_FILE]) pinClockFile(file, CLOCKS_DIR, NOW);
}

/** Puts both clock files back exactly as found (removed when there was none). */
export function restoreClocks(): void {
  for (const file of [ATTENDANCE_CLOCK_FILE, LEAVE_CLOCK_FILE]) restoreClockFile(file, CLOCKS_DIR);
}

/**
 * Permissions, workflows and policies that other packages' browser tests can reset. All idempotent.
 * Period close's package seed is not run: it adds a demo cycle for every legal entity, and entities
 * other packages' tests made (with cycles of their own) are still there while this runs. What the team
 * page reads of it, the overtime policy pack, is put back on its own.
 */
export async function restoreHomeSeed(): Promise<void> {
  for (const pkg of [
    '@solarhr/module-attendance',
    '@solarhr/module-leave',
    '@solarhr/module-joining',
  ]) {
    execFileSync('pnpm', ['--filter', pkg, 'seed'], {
      cwd: join(import.meta.dirname, '../../../..'),
      env: { ...process.env },
      stdio: 'pipe',
    });
  }
  await ensurePeriodClosePacks(database().db, await orgId(), { withDemoValues: true });
}

export interface HomeLogins {
  hr: string;
  hr2: string;
  lead: string;
  asha: string;
  bala: string;
}

export interface HomeIds {
  fixture: TeamFixture;
  logins: HomeLogins;
  /** Approval request ids the story refers to. */
  requests: {
    ashaLeave: string;
    ashaCorrection: string;
    lataLeave1: string;
    lataLeave2: string;
    lataCorrection: string;
    positionChange: string;
    bankChange: string;
  };
}

export async function removeHomeData(): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  // Position changes proposed on this package's seats, with their approvals (picked by seat code).
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const changes = `select c.id from position_change_requests c join positions p on p.id = c.position_id where p.code like $1`;
    const requests = `select id from approval_requests where entity_id in (${changes})`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(`delete from ${table} where request_id in (${requests})`, [`${PREFIX}-%`]);
    }
    await c.query(`delete from approval_requests where entity_id in (${changes})`, [`${PREFIX}-%`]);
    await c.query(`delete from position_change_requests where id in (${changes})`, [`${PREFIX}-%`]);
    // Bank changes proposed for this package's people, with their approvals and the rows themselves.
    const mine = `select e.person_id from employments e join positions p on p.id = e.position_id where p.code like $1`;
    const banks = `select id from person_bank_accounts where person_id in (${mine})`;
    const bankRequests = `select id from approval_requests where entity_id in (${banks})`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(`delete from ${table} where request_id in (${bankRequests})`, [`${PREFIX}-%`]);
    }
    await c.query(`delete from approval_requests where entity_id in (${banks})`, [`${PREFIX}-%`]);
    await c.query(`delete from person_bank_accounts where person_id in (${mine})`, [`${PREFIX}-%`]);
    // Policies this package's people were asked to acknowledge (the story's own request, below).
    await c.query(`delete from joining_acknowledgements where person_id in (${mine})`, [
      `${PREFIX}-%`,
    ]);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  await removeTeamFixture(database().db, org, PREFIX);
  // The logins of the last run are switched off (never deleted: approvals refer to them), so repeated
  // runs never leave a second active "Rohit Iyer" to be found by name.
  if (existsSync(IDS_FILE)) {
    const { logins } = JSON.parse(readFileSync(IDS_FILE, 'utf8')) as HomeIds;
    await pool.query(`update users set status = 'disabled' where id = any($1::uuid[])`, [
      Object.values(logins),
    ]);
  }
  // The joiner the home's task rows are about (made by the joining package's own helper, removed by its own).
  await restoreJoiningData();
}

/**
 * Creates the team (a line of three with a vacant seat and a joiner), links the people to the given
 * logins, accrues leave, and makes the work the story is about: Asha's leave and correction waiting
 * for her lead; Bala on approved leave today; the lead's own requests waiting for HR (nobody above
 * her has a login, so HR is the fallback); and a change to a seat proposed by the second HR person.
 */
export async function createHomeData(logins: HomeLogins): Promise<HomeIds> {
  const { db, pool } = database();
  const org = await orgId();
  const fixture = await createTeamFixture(db, org, {
    prefix: PREFIX,
    joinerStart: DAYS.joins,
    managerGrade: 'L3',
    // An office grade: no selfie, no location check, so a punch from the home needs nothing else.
    staffGrade: 'L5',
  });
  // The fixture names its people for period close; this package's tests search by its own suffix.
  await pool.query(
    `update people set full_name = replace(full_name, 'Demo-Close', $2) where id = any($1::uuid[])`,
    [Object.values(fixture.persons), SUFFIX],
  );
  // Dev has no part in a story: the name the palette tests need in the list of people (see PEOPLE.fuzzy).
  await pool.query(`update people set full_name = $2 where id = $1`, [
    fixture.persons.dev,
    PEOPLE.fuzzy,
  ]);
  for (const key of ['lead', 'asha', 'bala'] as const) {
    await pool.query(`update people set user_id = $1 where id = $2`, [
      logins[key],
      fixture.persons[key],
    ]);
  }
  const at = { now: new Date(NOW) };
  /** An instant some days before the story's, so a request has already waited. */
  const daysBefore = (days: number) => ({ now: new Date(Date.parse(NOW) - days * 86_400_000) });
  // Everybody's leave is accrued as HR would run it.
  // Only this package's people are accrued: an organisation-wide run would credit the seeded people
  // too and change what other packages' leave screens list.
  await asActor(logins.hr, (s) =>
    runAccrual(s, { from: '2026-01-01', to: TODAY, personIds: Object.values(fixture.persons) }, at),
  );
  const typeId = async (userId: string) =>
    asActor(userId, async (s) => {
      const types = await listLeaveTypes(s, { asOf: TODAY });
      return (types.find((x) => x.code === 'EL') ?? types[0]!).id;
    });
  const apply = async (
    userId: string,
    from: string,
    to: string,
    reason: string,
    when: { now: Date } = at,
  ) =>
    asActor(userId, async (s) =>
      applyForLeave(
        s,
        {
          leaveTypeId: await typeId(userId),
          fromDate: from,
          toDate: to,
          startPortion: 'full',
          endPortion: 'full',
          reason,
        },
        when,
      ),
    );
  const approvalOf = async (entityId: string): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      `select id from approval_requests where entity_id = $1 order by created_at desc limit 1`,
      [entityId],
    );
    return rows[0]!.id;
  };

  // Bala is on leave today, approved by the lead, so the team shows one person on leave.
  const bala = await apply(logins.bala, DAYS.balaLeave, DAYS.balaLeave, 'Family function in town.');
  await asActor(logins.lead, async (s) =>
    approveRequest(s, await approvalOf(bala.id), { comment: null }, at),
  );
  // Asha's work for her lead.
  const ashaLeave = await apply(
    logins.asha,
    DAYS.leaveFrom,
    DAYS.leaveTo,
    'Visiting family out of town.',
  );
  const ashaCorrection = await asActor(logins.asha, (s) =>
    requestRegularisation(
      s,
      { workDate: DAYS.correction, kind: 'wfh', reason: 'Worked from home on Thursday.' },
      // A minute after the leave request, so lists ordered by time never tie (a tie sorts by id).
      { now: new Date(Date.parse(NOW) + 60_000) },
    ),
  );
  // The lead's own requests wait for HR: two leave days and a correction.
  const lataLeave1 = await apply(
    logins.lead,
    DAYS.lataLeave1,
    DAYS.lataLeave1,
    'Dentist appointment.',
  );
  const lataLeave2 = await apply(
    logins.lead,
    DAYS.lataLeave2,
    DAYS.lataLeave2,
    'Moving house, one day.',
    daysBefore(4),
  );
  const lataCorrection = await asActor(logins.lead, (s) =>
    requestRegularisation(
      s,
      { workDate: DAYS.correction, kind: 'wfh', reason: 'Worked from home on Thursday.' },
      daysBefore(1),
    ),
  );
  // A seat change proposed by the second HR person: it waits for the first.
  const change = await asActor(logins.hr2, (s) =>
    proposeChange(s, {
      kind: 'freeze',
      positionId: fixture.seats.vacant,
      effectiveFrom: DAYS.leaveFrom,
      reason: 'Hiring paused for this seat.',
    }),
  );
  // A bank account change proposed by the second HR person for the employee: a pay-related decision.
  const bank = await asActor(logins.hr2, (s) =>
    proposeBankAccount(s, fixture.persons.asha, {
      accountHolderName: 'Asha Pillai',
      bankName: 'Demo Bank (invented)',
      ifsc: 'DEMO0123456',
      accountType: 'savings',
      accountNumber: `9900${Math.floor(Math.random() * 1e8)
        .toString()
        .padStart(8, '0')}`,
      effectiveFrom: DAYS.leaveFrom,
    }),
  );
  // A joiner (made through the services by the joining package's own helper) whose first-day tasks
  // are given to the employee below: the home shows them.
  const dates = runDates();
  const joiner = await joinerFor(
    'screens',
    dates,
    await actorOf(logins.hr2),
    await actorOf(logins.hr),
    '',
  );
  // The three tasks are given to the employee by name, not by role: other packages' joiners keep tasks
  // for the same role in the shared database, and those must never show on this employee's home.
  // The tasks' due dates follow the day the tests run (the joining package works from today). The
  // home's rows are shot as they are, so this package's joiner gets fixed, distinct dates far ahead:
  // nothing is overdue, nothing moves, and the rows keep their order.
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    await c.query(
      `update joining_tasks set due_date = case key
         when 'laptop' then date '2031-01-12'
         when 'email_account' then date '2031-01-13'
         when 'sim_card' then date '2031-01-14'
         else due_date end,
         assignee_user_id = $2
       where joining_id = $1 and key in ('laptop', 'email_account', 'sim_card')`,
      [joiner.joiningId, logins.asha],
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  const ids: HomeIds = {
    fixture,
    logins,
    requests: {
      ashaLeave: await approvalOf(ashaLeave.id),
      ashaCorrection: await approvalOf(ashaCorrection.id),
      lataLeave1: await approvalOf(lataLeave1.id),
      lataLeave2: await approvalOf(lataLeave2.id),
      lataCorrection: await approvalOf(lataCorrection.id),
      positionChange: change.approvalRequestId,
      bankChange: bank.approvalRequestId,
    },
  };
  mkdirSync(dirname(IDS_FILE), { recursive: true });
  writeFileSync(IDS_FILE, JSON.stringify(ids));
  return ids;
}

export async function closeAllHomeDbs(): Promise<void> {
  await closeHomeDb();
  await closeJoiningDb();
}

export function readIds(): HomeIds {
  return JSON.parse(readFileSync(IDS_FILE, 'utf8')) as HomeIds;
}

/** Two more leave requests and a correction from Asha for her lead: work for the keyboard-only check. */
export async function createMoreWork(): Promise<void> {
  const ids = readIds();
  const at = { now: new Date(NOW) };
  const typeId = await asActor(ids.logins.asha, async (s) => {
    const types = await listLeaveTypes(s, { asOf: TODAY });
    return (types.find((x) => x.code === 'EL') ?? types[0]!).id;
  });
  for (const [from, reason] of [
    ['2026-11-23', 'Short break after the festival.'],
    ['2026-11-24', 'Doctor appointment and rest.'],
  ] as const) {
    await asActor(ids.logins.asha, (s) =>
      applyForLeave(
        s,
        {
          leaveTypeId: typeId,
          fromDate: from,
          toDate: from,
          startPortion: 'full',
          endPortion: 'full',
          reason,
        },
        at,
      ),
    );
  }
}

/**
 * HR asks an existing employee (who never joined through the joining module) to acknowledge the
 * current wording of the code of conduct: the seam later packages use. Returns the policy's title.
 */
export async function askToAcknowledge(hrUserId: string, personId: string): Promise<string> {
  const { pool } = database();
  const { rows } = await pool.query<{ id: string; title: string }>(
    `select v.id, p.title from joining_policy_versions v join joining_policies p on p.id = v.policy_id
      where p.key = 'code_of_conduct' order by v.version_no desc limit 1`,
  );
  await asActor(hrUserId, (s) =>
    requestAcknowledgement(s, { policyVersionId: rows[0]!.id, personIds: [personId] }),
  );
  return rows[0]!.title;
}

/** Moves a person's joining to a date: a colleague who joined this month, for the Company page. */
export async function joinedOn(personId: string, date: string): Promise<void> {
  const { pool } = database();
  await pool.query(`update employments set start_date = $2 where person_id = $1`, [personId, date]);
  await pool.query(
    `update employment_details set date_of_joining = $2
      where employment_id in (select id from employments where person_id = $1)`,
    [personId, date],
  );
}
