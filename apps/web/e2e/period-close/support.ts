import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  approveRequest,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { nextTestPhone } from '@solarhr/core/testing';
import { createDb, roleAssignments, roles, users } from '@solarhr/db';
import { and, eq } from '@solarhr/db/orm';
import { requestRegularisation, setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import {
  applyForLeave,
  listLeaveTypes,
  lossOfPay,
  reverseLossOfPay,
  setLeaveClockOverride,
} from '@solarhr/module-leave';
import {
  computePeriodOvertime,
  payableDays,
  periodsFor,
  previewPayableDays,
  requestLateLossOfPay,
  setPeriodCloseClockOverride,
} from '@solarhr/module-period-close';
import {
  addWorkedDay,
  createChainFixture,
  createTeamFixture,
  removeTeamFixture,
  workingDays,
  type TeamFixture,
} from '@solarhr/module-period-close/testing';
import { ATTENDANCE_CLOCK_FILE } from '../attendance/env';
import { LEAVE_CLOCK_FILE } from '../leave/env';
import {
  ATTENDANCE_CLOCK_BACKUP,
  CLOSE_CLOCK_BACKUP,
  CLOSE_CLOCK_FILE,
  CHAIN_LEVELS,
  CHAIN_PREFIX,
  DAYS,
  LEAVE_CLOCK_BACKUP,
  NOW,
  PERIOD,
  PREFIX,
} from './env';

/*
 * Database access for the period-close browser tests only (the e2e database, never production).
 * Everything this package creates sits under a prefix of its own (the legal entity `WPE`, its seats
 * `WPE-…`, people and logins named `…Demo-Close…`) and is found again by id, so removing it never
 * touches another package's rows. The servers read their clocks from files: the setup fixes all
 * three on the same instant and the cleanup puts the other two back.
 */

/** The test process computes with the same fixed instant as the servers (decision handlers read the module clocks). */
for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride]) {
  set(() => new Date(NOW));
}

let client: ReturnType<typeof createDb> | undefined;
function database() {
  client ??= createDb(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export async function closeCloseDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}

const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));

/** Fixes the clocks of period close, attendance and leave on one instant (and remembers the other two). */
export function pinClocks(iso = NOW): void {
  for (const [file, backup] of [
    [ATTENDANCE_CLOCK_FILE, ATTENDANCE_CLOCK_BACKUP],
    [LEAVE_CLOCK_FILE, LEAVE_CLOCK_BACKUP],
  ] as const) {
    if (!existsSync(backup))
      writeFileSync(backup, existsSync(file) ? readFileSync(file, 'utf8') : '');
    writeFileSync(file, iso);
  }
  // The close clock file is put back exactly as found (removed when there was none), so no group after
  // this one runs on this package's date.
  mkdirSync(dirname(CLOSE_CLOCK_BACKUP), { recursive: true });
  if (!existsSync(CLOSE_CLOCK_BACKUP)) {
    const existed = existsSync(CLOSE_CLOCK_FILE);
    writeFileSync(
      CLOSE_CLOCK_BACKUP,
      JSON.stringify({ existed, content: existed ? readFileSync(CLOSE_CLOCK_FILE, 'utf8') : '' }),
    );
  }
  writeFileSync(CLOSE_CLOCK_FILE, iso);
}

/**
 * Puts the attendance and leave clocks back as the setup found them, and the close clock file exactly as
 * it was (removed when there was none). Runs first in the teardown, which Playwright runs also when the
 * group failed half-way.
 */
export function restoreClocks(): void {
  for (const [file, backup] of [
    [ATTENDANCE_CLOCK_FILE, ATTENDANCE_CLOCK_BACKUP],
    [LEAVE_CLOCK_FILE, LEAVE_CLOCK_BACKUP],
  ] as const) {
    if (existsSync(backup)) {
      const before = readFileSync(backup, 'utf8');
      if (before) writeFileSync(file, before);
    }
  }
  if (existsSync(CLOSE_CLOCK_BACKUP)) {
    const saved = JSON.parse(readFileSync(CLOSE_CLOCK_BACKUP, 'utf8')) as {
      existed: boolean;
      content: string;
    };
    if (saved.existed) writeFileSync(CLOSE_CLOCK_FILE, saved.content);
    else rmSync(CLOSE_CLOCK_FILE, { force: true });
    rmSync(CLOSE_CLOCK_BACKUP, { force: true });
  }
}

/**
 * Restores permissions, workflows and the overtime policy (and attendance's) that other packages' browser
 * tests can reset (the rules tests clear every policy version). All idempotent.
 */
export function restoreCloseSeed(): void {
  for (const pkg of ['@solarhr/module-attendance', '@solarhr/module-period-close']) {
    execFileSync('pnpm', ['--filter', pkg, 'seed'], {
      cwd: join(import.meta.dirname, '../../../..'),
      env: { ...process.env },
      stdio: 'pipe',
    });
  }
}

/** Removes everything this package made, by its prefix (the append-only tables included: owner, triggers off). */
export async function removeCloseData(): Promise<void> {
  const org = await orgId();
  await removeTeamFixture(database().db, org, CHAIN_PREFIX);
  await removeTeamFixture(database().db, org, PREFIX);
}

export interface CloseLogins {
  director: string;
  head: string;
  lead: string;
  asha: string;
  hr: string;
  hr2: string;
}

export interface CloseIds {
  fixture: TeamFixture;
  logins: CloseLogins;
  periodId: string;
  previousId: string;
  nextId: string;
  /** The period of the deep line (its own legal entity). */
  deepPeriodId: string;
}

/**
 * Creates the team (a three-level line with a vacant seat and a joiner), links the people to the given
 * logins, adds worked days for the period (and the one before) except the planned absences and the
 * overtime day, and returns the period's id. All in 2031.
 */
export async function createCloseData(logins: CloseLogins): Promise<CloseIds> {
  const { db, pool } = database();
  const org = await orgId();
  const fixture = await createTeamFixture(db, org, { prefix: PREFIX, joinerStart: DAYS.joined });
  for (const key of ['director', 'head', 'lead', 'asha'] as const) {
    await pool.query(`update people set user_id = $1 where id = $2`, [
      logins[key],
      fixture.persons[key],
    ]);
  }
  const days = [...workingDays('2031-05-26', '2031-06-25'), ...workingDays(PERIOD.from, PERIOD.to)];
  for (const key of ['director', 'head', 'lead', 'asha', 'bala', 'dev', 'chetan'] as const) {
    const start = key === 'chetan' ? DAYS.joined : '2020-01-01';
    for (const date of days) {
      if (date < start) continue;
      if (key === 'asha' && date === DAYS.absent) continue;
      if (key === 'dev' && date === DAYS.devAbsent) continue;
      if (key === 'asha' && date === DAYS.overtime) {
        await addWorkedDay(db, org, fixture.persons[key], date, '09:00', '19:15');
      } else {
        await addWorkedDay(db, org, fixture.persons[key], date);
      }
    }
  }
  const hr = await actorOf(logins.hr);
  const periods = await withScope(db, hr, (s) =>
    periodsFor(s, { legalEntityId: fixture.entityId, from: '2031-05-30', to: '2031-08-05' }),
  );
  const byFrom = (from: string) => periods.find((p) => p.fromDate === from)!.id;
  // Overtime is worked out as HR would: Asha's goes to her manager.
  await withScope(db, hr, (s) =>
    computePeriodOvertime(s, { periodId: byFrom(PERIOD.from) }, { now: new Date(NOW) }),
  );
  // A line six managers deep in an entity of its own, for the phone screen; managers get logins so they count as confirmers.
  const chain = await createChainFixture(db, org, { prefix: CHAIN_PREFIX, levels: CHAIN_LEVELS });
  for (const manager of chain.managers) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, org), eq(roles.key, 'hiring_manager')));
    const id = crypto.randomUUID();
    await db.insert(users).values({
      id,
      orgId: org,
      name: manager.name,
      email: `${id}@demo.solarhr.test`,
      emailVerified: true,
      phoneNumber: await nextTestPhone(pool),
      phoneNumberVerified: true,
      userType: 'staff',
    });
    await db.insert(roleAssignments).values({
      orgId: org,
      userId: id,
      roleId: role!.id,
      scopeType: 'all',
      effectiveFrom: '2024-04-01',
    });
    await pool.query(`update people set user_id = $1 where id = $2`, [id, manager.personId]);
  }
  const deep = await withScope(db, hr, (s) =>
    periodsFor(s, { legalEntityId: chain.entityId, from: PERIOD.from, to: PERIOD.from }),
  );
  return {
    fixture,
    logins,
    deepPeriodId: deep[0]!.id,
    periodId: byFrom(PERIOD.from),
    previousId: byFrom('2031-05-26'),
    nextId: byFrom('2031-07-26'),
  };
}

export async function actorOf(userId: string): Promise<Actor> {
  return loadActor(database().db, { orgId: await orgId(), userId });
}

/** The approval request of a record (a correction, overtime, adjustment). */
async function approvalOf(entityId: string): Promise<string> {
  const { rows } = await database().pool.query<{ id: string }>(
    `select id from approval_requests where entity_id = $1 order by created_at desc limit 1`,
    [entityId],
  );
  return rows[0]!.id;
}

/** Approves the approval of a record as the given login (the story's approvals that other packages own the screens for). */
export async function approveAs(userId: string, entityId: string): Promise<void> {
  const actor = await actorOf(userId);
  const id = await approvalOf(entityId);
  await withScope(database().db, actor, (s) =>
    approveRequest(s, id, { comment: null }, { now: new Date(NOW) }),
  );
}

/** Asha asks for the absent day to be corrected (a missed punch) and her lead approves it. */
export async function regulariseAbsence(ids: CloseIds): Promise<void> {
  const asha = await actorOf(ids.logins.asha);
  const row = await withScope(database().db, asha, (s) =>
    requestRegularisation(
      s,
      {
        workDate: DAYS.absent,
        kind: 'missed_punch',
        requestedIn: ist(DAYS.absent, '09:00').toISOString(),
        requestedOut: ist(DAYS.absent, '18:00').toISOString(),
        reason: 'Forgot to punch, was on site.',
      },
      { now: new Date(NOW) },
    ),
  );
  await approveAs(ids.logins.lead, row.id);
}

/** What the lock says to a correction and a leave request inside the closed period (error codes). */
export async function probeLock(ids: CloseIds): Promise<{ correction: string; leave: string }> {
  const { db } = database();
  const asha = await actorOf(ids.logins.asha);
  const code = async (work: () => Promise<unknown>) => {
    try {
      await work();
      return 'accepted';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  const correction = await code(() =>
    withScope(db, asha, (s) =>
      requestRegularisation(
        s,
        { workDate: DAYS.locked, kind: 'wfh', reason: 'Worked from home that day.' },
        { now: new Date(NOW) },
      ),
    ),
  );
  const leave = await code(() =>
    withScope(db, asha, async (s) => {
      const types = await listLeaveTypes(s, { asOf: DAYS.leaveLocked, includeInactive: true });
      const unpaid = types.find((x) => x.version && !x.version.paid) ?? types[0]!;
      return applyForLeave(
        s,
        {
          leaveTypeId: unpaid.id,
          fromDate: DAYS.leaveLocked,
          toDate: DAYS.leaveLocked,
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Family function.',
        },
        { now: new Date(NOW) },
      );
    }),
  );
  return { correction, leave };
}

/** The payable days of the closed period as HR reads them. */
export async function readPayable(ids: CloseIds, personId?: string) {
  const hr = await actorOf(ids.logins.hr);
  return withScope(database().db, hr, (s) =>
    payableDays(s, { periodId: ids.periodId, ...(personId ? { personIds: [personId] } : {}) }),
  );
}

/** Corrections after the close: late loss of pay for one day, and the reversal of the converted absence. */
export async function correctAfterClose(ids: CloseIds): Promise<void> {
  const { db } = database();
  const hr = await actorOf(ids.logins.hr);
  const adjustment = await withScope(db, hr, (s) =>
    requestLateLossOfPay(
      s,
      {
        personId: ids.fixture.persons.asha,
        workDate: DAYS.late,
        milliDays: 1000,
        reason: 'Found absent in the audit.',
      },
      { now: new Date(NOW) },
    ),
  );
  await approveAs(ids.logins.hr2, adjustment.id);
  const register = await withScope(db, hr, (s) =>
    lossOfPay(s, {
      from: DAYS.devAbsent,
      to: DAYS.devAbsent,
      personIds: [ids.fixture.persons.dev],
    }),
  );
  await withScope(db, hr, (s) =>
    reverseLossOfPay(
      s,
      { entryId: register.days[0]!.id, reason: 'Was on approved site work.' },
      { now: new Date(NOW) },
    ),
  );
}

/** The next period's live figures (late loss of pay and earlier reversals land here). */
export async function readNextPeriod(ids: CloseIds) {
  const hr = await actorOf(ids.logins.hr);
  return withScope(database().db, hr, (s) =>
    previewPayableDays(s, { periodId: ids.nextId }, { now: new Date(NOW) }),
  );
}

/** Whether a closed day of a person is refused to the day sheet's own correction (database view of the lock). */
export async function periodStatus(
  periodId: string,
): Promise<{ status: string; currentVersion: number }> {
  const { rows } = await database().pool.query<{ status: string; current_version: number }>(
    `select status, current_version from period_close_periods where id = $1`,
    [periodId],
  );
  return { status: rows[0]!.status, currentVersion: rows[0]!.current_version };
}
