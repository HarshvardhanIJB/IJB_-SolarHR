import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  findOrgIdBySlug,
  getEnv,
  loadActor,
  systemActor,
  withScope,
  approveRequest,
} from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { recomputeDays, punch } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import {
  applyForLeave,
  lossOfPay,
  registerLeaveSeams,
  runAccrual,
  runCompOffJob,
} from '@solarhr/module-leave';
import { ATTENDANCE_CLOCK_FILE } from '../attendance/env';
import { pinClockFile, restoreClockFile } from '../shared/clock-files';
import {
  CALENDAR_NAME,
  DAYS,
  HOLIDAY_NAME,
  LEAVE_CLOCK_FILE,
  NOW,
  PEOPLE,
  SEATS,
  WORKED_HOLIDAY_NAME,
} from './env';

/*
 * Database access for the leave browser tests only (the e2e database, never production). Everything
 * this package creates is under a prefix of its own (seats `LVE-`, people and logins named
 * `Demo-Leave…`, the calendar `E2E leave …`) and is found again by id, so restoring it never touches
 * another package's rows.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export async function closeLeaveDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}

/**
 * Restores permissions, workflows, leave types, the policy and the demo calendar (all idempotent; other
 * packages' browser tests can reset parts of them), then removes this package's own data.
 */
export async function restoreLeaveSeed(): Promise<void> {
  execFileSync('pnpm', ['--filter', '@solarhr/module-leave', 'seed'], {
    cwd: join(import.meta.dirname, '../../../..'),
    env: { ...process.env },
    stdio: 'pipe',
  });
}

/** Where the clock files' records are kept (the group's own git-ignored folder). */
const CLOCKS_DIR = join(import.meta.dirname, '.auth');

/** Sets the server's leave clock to an instant (the first call remembers what the file held). */
export function setLeaveClock(iso: string): void {
  pinClockFile(LEAVE_CLOCK_FILE, CLOCKS_DIR, iso);
}

/** Sets the server's attendance clock to an instant, remembering what the file held. */
export function setAttendanceClock(iso: string): void {
  pinClockFile(ATTENDANCE_CLOCK_FILE, CLOCKS_DIR, iso);
}

/** Puts the leave and attendance clock files back exactly as found (removed when there was none). */
export function restoreClocks(): void {
  restoreClockFile(LEAVE_CLOCK_FILE, CLOCKS_DIR);
  restoreClockFile(ATTENDANCE_CLOCK_FILE, CLOCKS_DIR);
}

const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));

/** Removes everything this package made (by id, through its own seats), so a run starts from nothing of ours. */
export async function removeLeaveData(): Promise<void> {
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    // This package's people: those on its own seats, and any left without one (another package's reset removes seats).
    const mine = `select e.person_id from employments e join positions p on p.id = e.position_id where p.code like 'LVE-%' union select id from people where full_name like '%Demo-Leave%' and import_ref is null`;
    const requests = `select id from leave_requests where person_id in (${mine})`;
    const cancellations = `select id from leave_cancellations where person_id in (${mine})`;
    const adjustments = `select id from leave_adjustments where person_id in (${mine})`;
    const claims = `select id from attendance_holiday_claims where person_id in (${mine})`;
    const calendarVersions = `select v.id from leave_holiday_calendar_versions v join leave_holiday_calendars c on c.id = v.calendar_id where c.name like 'E2E leave%'`;
    const ids = `(${requests}) union (${cancellations}) union (${adjustments}) union (${claims}) union (${calendarVersions})`;
    await c.query(
      `delete from approval_actions where request_id in (select id from approval_requests where entity_id in (${ids}))`,
    );
    await c.query(
      `delete from approval_assignments where request_id in (select id from approval_requests where entity_id in (${ids}))`,
    );
    await c.query(
      `delete from approval_request_steps where request_id in (select id from approval_requests where entity_id in (${ids}))`,
    );
    await c.query(`delete from approval_requests where entity_id in (${ids})`);
    for (const table of [
      'leave_credit_notices',
      'leave_loss_of_pay',
      'leave_ledger_entries',
      'leave_cancellations',
      'leave_adjustments',
      'attendance_holiday_claims',
      'attendance_daily_records',
      'attendance_punches',
      'attendance_day_markers',
    ]) {
      await c.query(`delete from ${table} where person_id in (${mine})`);
    }
    await c.query(`delete from leave_requests where person_id in (${mine})`);
    await c.query(
      `delete from leave_holidays where version_id in (select v.id from leave_holiday_calendar_versions v join leave_holiday_calendars c on c.id = v.calendar_id where c.name like 'E2E leave%')`,
    );
    await c.query(
      `delete from leave_holiday_calendar_versions where calendar_id in (select id from leave_holiday_calendars where name like 'E2E leave%')`,
    );
    await c.query(`delete from leave_holiday_calendars where name like 'E2E leave%'`);
    await c.query(`delete from person_details where person_id in (${mine})`);
    await c.query(
      `delete from employments where position_id in (select id from positions where code like 'LVE-%')`,
    );
    await c.query(`delete from people where id in (${mine})`);
    await c.query(
      `delete from position_versions where position_id in (select id from positions where code like 'LVE-%')`,
    );
    await c.query(`delete from positions where code like 'LVE-%'`);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

export interface LeaveLogins {
  manager: string;
  employee: string;
  other: string;
}

/**
 * Creates this package's three seats (a manager, two employees reporting to them) with invented
 * people linked to the given logins, a published 2030 calendar with two holidays and one optional
 * day, and the accrual of their leave up to the fixed day. All in 2030 so nothing depends on the day
 * the tests run.
 */
export async function createLeaveData(
  logins: LeaveLogins,
): Promise<{ employeeId: string; otherId: string; managerId: string }> {
  const { pool, db } = database();
  const org = await orgId();
  const one = async <T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T> => {
    const { rows } = await pool.query<T>(sql, params);
    return rows[0]!;
  };
  const grade = async (code: string) =>
    (
      await one<{ id: string }>(`select id from grades where org_id = $1 and code = $2`, [
        org,
        code,
      ])
    ).id;
  const department = (
    await one<{ id: string }>(
      `select id from departments where org_id = $1 order by code limit 1`,
      [org],
    )
  ).id;
  const entity = (
    await one<{ id: string }>(
      `select id from legal_entities where org_id = $1 order by code limit 1`,
      [org],
    )
  ).id;
  const location = (
    await one<{ id: string }>(
      `select id from locations where org_id = $1 and state_code is not null order by code limit 1`,
      [org],
    )
  ).id;

  const seat = async (code: string, title: string, gradeCode: string, reportsTo: string | null) => {
    const position = await one<{ id: string }>(
      `insert into positions (org_id, code) values ($1, $2) returning id`,
      [org, code],
    );
    await pool.query(
      `insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id, location_id, reports_to_position_id, change_reason)
       values ($1, $2, '2020-01-01', 'active', $3, $4, $5, $6, $7, $8, 'E2E leave')`,
      [org, position.id, title, department, await grade(gradeCode), entity, location, reportsTo],
    );
    return position.id;
  };
  const person = async (name: string, positionId: string, userId: string, gender: string) => {
    const row = await one<{ id: string }>(
      `insert into people (org_id, full_name, work_email, user_id) values ($1, $2, $3, $4) returning id`,
      [org, name, `${name.split(' ')[0]!.toLowerCase()}.leave@demo.solarhr.test`, userId],
    );
    await pool.query(
      `insert into employments (org_id, person_id, position_id, start_date, source) values ($1, $2, $3, '2020-01-01', 'e2e-leave')`,
      [org, row.id, positionId],
    );
    await pool.query(`insert into person_details (org_id, person_id, gender) values ($1, $2, $3)`, [
      org,
      row.id,
      gender,
    ]);
    return row.id;
  };
  const managerSeat = await seat(SEATS.manager, 'Leave test lead', 'L6', null);
  const employeeSeat = await seat(SEATS.employee, 'Leave test engineer', 'L4', managerSeat);
  const otherSeat = await seat(SEATS.other, 'Leave test technician', 'L4', managerSeat);
  const managerId = await person(PEOPLE.manager, managerSeat, logins.manager, 'male');
  const employeeId = await person(PEOPLE.employee, employeeSeat, logins.employee, 'female');
  const otherId = await person(PEOPLE.other, otherSeat, logins.other, 'male');

  // A published 2030 calendar of this package's own: one fixed holiday inside the story's week, one
  // that is worked, and one optional day. It is published as seeded data (no approval), like the demo calendar.
  const calendar = await one<{ id: string }>(
    `insert into leave_holiday_calendars (org_id, year, name, scope_type) values ($1, 2030, $2, 'all') returning id`,
    [org, CALENDAR_NAME],
  );
  const version = await one<{ id: string }>(
    `insert into leave_holiday_calendar_versions (org_id, calendar_id, version_no, status) values ($1, $2, 1, 'draft') returning id`,
    [org, calendar.id],
  );
  for (const [date, label, kind] of [
    [DAYS.holiday, HOLIDAY_NAME, 'fixed'],
    [DAYS.workedHoliday, WORKED_HOLIDAY_NAME, 'fixed'],
    ['2030-03-20', 'Demo Optional Day', 'optional'],
  ]) {
    await pool.query(
      `insert into leave_holidays (org_id, version_id, date, label, kind) values ($1, $2, $3, $4, $5)`,
      [org, version.id, date, label, kind],
    );
  }
  await pool.query(`update leave_holiday_calendar_versions set status = 'pending' where id = $1`, [
    version.id,
  ]);
  await pool.query(
    `update leave_holiday_calendar_versions set status = 'published', published_at = now() where id = $1`,
    [version.id],
  );

  registerLeaveSeams();
  await withScope(db, systemActor(org), (s) =>
    runAccrual(
      s,
      { from: '2029-01-01', to: DAYS.to, personIds: [employeeId, otherId] },
      { now: new Date(NOW) },
    ),
  );
  return { employeeId, otherId, managerId };
}

/**
 * The story's compensatory off: the employee works a holiday, which raises a claim; the manager approves
 * it; the claim's decision time is pinned (it is the real wall clock in the engine) and the job credits it.
 */
export async function workTheHoliday(
  employeeUserId: string,
  managerUserId: string,
  employeeId: string,
): Promise<void> {
  const { db, pool } = database();
  const org = await orgId();
  registerLeaveSeams();
  const employee = await loadActor(db, { orgId: org, userId: employeeUserId });
  await withScope(db, employee, (s) =>
    punch(
      s,
      { idempotencyKey: 'e2e-leave-in', source: 'web' },
      { now: ist(DAYS.workedHoliday, '09:00') },
    ),
  );
  await withScope(db, employee, (s) =>
    punch(
      s,
      { idempotencyKey: 'e2e-leave-out', source: 'web' },
      { now: ist(DAYS.workedHoliday, '17:30') },
    ),
  );
  const { rows: claims } = await pool.query<{ id: string }>(
    `select id from attendance_holiday_claims where person_id = $1 and work_date = $2`,
    [employeeId, DAYS.workedHoliday],
  );
  const claim = claims[0];
  if (!claim) throw new Error('The worked holiday raised no claim');
  const { rows: approvals } = await pool.query<{ id: string }>(
    `select id from approval_requests where entity_id = $1`,
    [claim.id],
  );
  const manager = await loadActor(db, { orgId: org, userId: managerUserId });
  await withScope(db, manager, (s) =>
    approveRequest(s, approvals[0]!.id, { comment: null }, { now: new Date(NOW) }),
  );
  await pool.query(`update attendance_holiday_claims set decided_at = $2 where id = $1`, [
    claim.id,
    NOW,
  ]);
  await runCompOffJob(db, { now: new Date(NOW) });
}

/** Recomputes the days of the given people up to the fixed day (attendance reads leave and holidays). */
export async function recomputeAttendanceDays(personIds: string[]): Promise<void> {
  const { db } = database();
  const org = await orgId();
  registerLeaveSeams();
  await withScope(db, systemActor(org), (s) =>
    recomputeDays(s, { personIds, from: '2030-03-01', to: DAYS.to, now: new Date(NOW) }),
  );
}

/** What period close and payroll read: loss of pay for March 2030, as the payroll role sees it. */
export async function readLossOfPayExport(userId: string, personIds: string[]) {
  const { db } = database();
  const org = await orgId();
  const actor = await loadActor(db, { orgId: org, userId });
  return withScope(db, actor, (s) =>
    lossOfPay(s, { from: '2030-03-01', to: '2030-03-31', personIds }),
  );
}

/** The day record of a person, for checks that attendance shows leave. */
export async function dayStatus(
  personId: string,
  date: string,
): Promise<{ status: string; holidayLabel: string | null } | null> {
  const { rows } = await database().pool.query<{ status: string; holiday_label: string | null }>(
    `select status, holiday_label from attendance_daily_records where person_id = $1 and work_date = $2`,
    [personId, date],
  );
  return rows[0] ? { status: rows[0].status, holidayLabel: rows[0].holiday_label } : null;
}

/**
 * Leave already on the books for the screen checks, made through the services as the product does:
 * the employee has one approved day and a request waiting; the other employee has a day taken last
 * week and a request waiting. The story's own days are left free.
 */
export async function createExistingLeave(users: {
  employee: string;
  other: string;
  manager: string;
}): Promise<void> {
  const { db, pool } = database();
  const org = await orgId();
  registerLeaveSeams();
  const now = new Date(NOW);
  const typeId = async (code: string) =>
    (
      await pool.query<{ id: string }>(
        `select id from leave_types where org_id = $1 and code = $2`,
        [org, code],
      )
    ).rows[0]!.id;
  const apply = async (userId: string, code: string, from: string, to: string, reason: string) => {
    const actor = await loadActor(db, { orgId: org, userId });
    return withScope(db, actor, async (s) =>
      applyForLeave(
        s,
        {
          leaveTypeId: await typeId(code),
          fromDate: from,
          toDate: to,
          startPortion: 'full',
          endPortion: 'full',
          reason,
        },
        { now },
      ),
    );
  };
  const approve = async (requestId: string) => {
    const manager = await loadActor(db, { orgId: org, userId: users.manager });
    const { rows } = await pool.query<{ id: string }>(
      `select id from approval_requests where entity_id = $1`,
      [requestId],
    );
    await withScope(db, manager, (s) => approveRequest(s, rows[0]!.id, { comment: null }, { now }));
  };
  await approve(
    (await apply(users.employee, 'SL', '2030-03-26', '2030-03-26', 'Dental appointment')).id,
  );
  await apply(users.employee, 'CL', '2030-03-27', '2030-03-28', 'Family visit');
  await approve((await apply(users.other, 'CL', '2030-03-07', '2030-03-07', 'Bank work')).id);
  await apply(users.other, 'EL', '2030-03-18', '2030-03-19', 'Short trip');
}
