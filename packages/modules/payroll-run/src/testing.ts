import { createHash } from 'node:crypto';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
import { seedPeriodCloseForTest } from '@solarhr/module-period-close/testing';
import { seedPayrollRun } from './seed';

export { addEmployeeLogin, grantRole } from '@solarhr/module-period-close/testing';

/**
 * Adds everything the payroll run needs to a seeded test database: the statutory rule packs and
 * period close (with attendance and leave under it), compensation's permissions, workflows and
 * policy packs, then this package's permissions, workflows, payroll policy with demo values, the
 * catalogue of one-offs and a demo pay group per legal entity.
 */
export async function seedPayrollRunForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedPeriodCloseForTest(t, options);
  await seedCompensationForTest(t, options);
  return seedPayrollRun(t.client.db, t.orgId, options);
}

// ---------------------------------------------------------------------------------------------
// The kit the database and browser tests share: a team of invented people with approved pay and
// contribution settings, a pay group, and closed attendance periods. Everything is made through the
// other modules' services and testing exports, under a prefix of the test's own.

import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { approvalAssignments, approvalRequests, employments, type Database } from '@solarhr/db';
import { approveRequest, rejectRequest, withScope, type Actor } from '@solarhr/core';
import {
  actorByEmail,
  createCompStaff,
  REVIEWER_EMAIL,
  type TestStaff,
} from '@solarhr/module-compensation/testing';
import { proposeContribution, proposePayAssignment } from '@solarhr/module-compensation';
import {
  computePeriodOvertime,
  convertRemainingAbsences,
  listOvertime,
  periodsFor,
  prepareClose,
  signOff,
} from '@solarhr/module-period-close';
import {
  addEmployeeLogin as addLogin,
  addWorkedDay,
  createTeamFixture,
  removeTeamFixture,
  TEAM_KEYS,
  workingDays,
  type TeamFixture,
  type TeamKey,
} from '@solarhr/module-period-close/testing';
import { proposeBankAccount, proposeIdentifier, updateDetails } from '@solarhr/module-people';
import { createPayGroup } from './groups';

export { createCompStaff, type TestStaff };
export { addWorkedDay, workingDays, TEAM_KEYS, type TeamFixture, type TeamKey };

export interface PayrollTeam {
  fx: TeamFixture;
  payGroupId: string;
  employments: Record<TeamKey, string>;
  /** Logins of the three managers (hiring_manager role) so sign-off can be told in turn. */
  managers: { director: Actor; head: Actor; lead: Actor };
  hr: Actor;
  admin: Actor;
  reviewer: Actor;
}

/** Annual pay of the invented team, in paise (₹6 lakh to ₹36 lakh; all inside the demo bands). */
export const TEAM_ANNUAL: Record<TeamKey, string> = {
  director: '360000000',
  head: '240000000',
  lead: '180000000',
  asha: '72000000',
  bala: '84000000',
  chetan: '96000000',
  dev: '60000000',
};

const as = <R>(db: Database, actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(db, actor, work);

/**
 * A team of seven invented people in a legal entity of their own, with approved pay and contribution
 * settings, a login for each of the three managers and a monthly pay group (paid on the last day,
 * reading the attendance period that ends in the month). `joinerStart` is the joiner's first day.
 */
export async function createPayrollTeam(
  t: Pick<SeededTestDatabase, 'client' | 'orgId' | 'id' | 'userId' | 'actor'>,
  options: { prefix: string; joinerStart: string; payFrom?: string; now?: Date },
): Promise<PayrollTeam> {
  const db = t.client.db;
  const fx = await createTeamFixture(db, t.orgId, {
    prefix: options.prefix,
    joinerStart: options.joinerStart,
  });
  const managers = {} as PayrollTeam['managers'];
  for (const key of ['director', 'head', 'lead'] as const)
    managers[key] = await addLogin(t, {
      name: fx.names[key],
      personId: fx.persons[key],
      roleKey: 'hiring_manager',
    });
  const hr = await t.actor('hradmin');
  const admin = await t.actor('admin');
  const reviewer = await actorByEmail(t, REVIEWER_EMAIL);
  const rows = await db
    .select({ id: employments.id, personId: employments.personId, start: employments.startDate })
    .from(employments)
    .where(
      inArray(
        employments.personId,
        TEAM_KEYS.map((k) => fx.persons[k]),
      ),
    );
  const employmentsByKey = {} as Record<TeamKey, string>;
  // Invented dates of birth (the provident fund age and the tax band come from them).
  const BORN: Record<TeamKey, string> = {
    director: '1970-03-04',
    head: '1976-11-19',
    lead: '1983-06-30',
    asha: '1994-02-14',
    bala: '1991-09-08',
    chetan: '1998-12-01',
    dev: '1996-07-22',
  };
  for (const key of TEAM_KEYS) {
    await as(db, hr, (s) =>
      updateDetails(s, fx.persons[key], { dateOfBirth: BORN[key], gender: 'undisclosed' }),
    );
    const row = rows.find((r) => r.personId === fx.persons[key])!;
    employmentsByKey[key] = row.id;
    const effectiveFrom =
      row.start > (options.payFrom ?? '2026-04-01') ? row.start : (options.payFrom ?? '2026-04-01');
    const pay = await as(db, hr, (s) =>
      proposePayAssignment(s, row.id, {
        annualPay: TEAM_ANNUAL[key],
        effectiveFrom,
        reason: 'joining',
        note: 'Payroll run test.',
      }),
    );
    await as(db, reviewer, (s) => approveRequest(s, pay.approvalRequestId));
    const contribution = await as(db, hr, (s) =>
      proposeContribution(s, row.id, {
        effectiveFrom,
        pfMember: true,
        pfRestrictToCeiling: true,
        pfEpsMember: true,
        stateCode: 'MH',
        ptIsWoman: false,
        lwfApplicable: false,
        minWage: null,
      }),
    );
    await as(db, reviewer, (s) => approveRequest(s, contribution.approvalRequestId));
  }
  const group = await as(db, hr, (s) =>
    createPayGroup(s, {
      legalEntityId: fx.entityId,
      code: `${options.prefix}-MONTHLY`,
      name: `${options.prefix} monthly payroll`,
      settings: {
        effectiveFrom: '2026-01-01',
        payDate: { kind: 'last_day' },
        attendanceRule: 'period_ending_in_month',
      },
    }),
  );
  return { fx, payGroupId: group.id, employments: employmentsByKey, managers, hr, admin, reviewer };
}

export interface CloseOptions {
  from: string;
  to: string;
  /** Days nobody was present for this person: converted to loss of pay at close. */
  absences?: { person: TeamKey; date: string }[];
  /** Late check-outs that become overtime (approved by the lead). */
  overtime?: { person: TeamKey; date: string; out: string }[];
  /** Whose month of overtime figures is rejected instead of approved. */
  rejectOvertime?: TeamKey[];
  /** Holidays of the demo calendar inside the period (no punches on them). */
  holidays?: string[];
  now: Date;
}

/** Records attendance for the team, signs off up the line, closes the period and returns its id. */
export async function closeAttendancePeriod(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  team: PayrollTeam,
  options: CloseOptions,
): Promise<string> {
  const db = t.client.db;
  const { fx } = team;
  const days = workingDays(options.from, options.to, options.holidays ?? []);
  const starts = new Map(
    (
      await db
        .select({ personId: employments.personId, start: employments.startDate })
        .from(employments)
        .where(
          inArray(
            employments.personId,
            TEAM_KEYS.map((k) => fx.persons[k]),
          ),
        )
    ).map((r) => [r.personId, r.start]),
  );
  for (const key of TEAM_KEYS) {
    const start = starts.get(fx.persons[key]) ?? '2020-01-01';
    for (const date of days) {
      if (date < start) continue;
      if (options.absences?.some((a) => a.person === key && a.date === date)) continue;
      const ot = options.overtime?.find((o) => o.person === key && o.date === date);
      await addWorkedDay(db, t.orgId, fx.persons[key], date, '09:00', ot?.out ?? '18:00');
    }
  }
  const [period] = await as(db, team.hr, (s) =>
    periodsFor(s, { legalEntityId: fx.entityId, from: options.from, to: options.from }),
  );
  const periodId = period!.id;
  if (options.absences?.length)
    await as(db, team.hr, (s) =>
      convertRemainingAbsences(
        s,
        { periodId, reason: 'Absent without leave.' },
        { now: options.now },
      ),
    );
  for (const key of ['lead', 'head', 'director'] as const)
    await as(db, team.managers[key], (s) => signOff(s, { periodId }, { now: options.now }));
  await as(db, team.hr, (s) => signOff(s, { periodId, groupKey: 'hr' }, { now: options.now }));
  if (options.overtime?.length) {
    await as(db, team.hr, (s) => computePeriodOvertime(s, { periodId }, { now: options.now }));
    const rows = await as(db, team.hr, (s) => listOvertime(s, { periodId }));
    for (const row of rows.filter((r) => r.status === 'pending')) {
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.entityType, 'period_close.overtime'),
            eq(approvalRequests.entityId, row.id),
          ),
        );
      if (request) {
        // Whoever it is assigned to: not everyone reports to the lead, and someone who has left
        // by the close has no reporting manager, so HR's fallback decides theirs.
        const [assigned] = await db
          .select({ userId: approvalAssignments.approverId })
          .from(approvalAssignments)
          .where(
            and(
              eq(approvalAssignments.requestId, request.id),
              eq(approvalAssignments.status, 'pending'),
            ),
          );
        const approver =
          [...Object.values(team.managers), team.reviewer, team.admin, team.hr].find(
            (m) => m.userId === assigned?.userId,
          ) ?? team.managers.lead;
        const rejected = options.rejectOvertime?.some((k) => fx.persons[k] === row.personId);
        await as(db, approver, (s) =>
          rejected
            ? rejectRequest(s, request.id, { comment: 'Not this month.' }, { now: options.now })
            : approveRequest(s, request.id, { comment: null }, { now: options.now }),
        );
      }
    }
  }
  const request = await as(db, team.hr, (s) => prepareClose(s, { periodId }, { now: options.now }));
  const [approval] = await db
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.entityType, 'period_close.close'),
        eq(approvalRequests.entityId, request.id),
      ),
    );
  // HR review: the compensation reviewer (an HR administrator) decides; the administrator is only the fallback.
  await as(db, team.reviewer, (s) =>
    approveRequest(s, approval!.id, { comment: null }, { now: options.now }),
  );
  return periodId;
}

/** Ten digits that are a team's own: stories with different prefixes share no PAN or account. */
const teamDigits = (prefix: string): string =>
  BigInt(`0x${createHash('sha256').update(prefix).digest('hex').slice(0, 12)}`)
    .toString()
    .padStart(10, '0')
    .slice(-10);

/** An invented PAN of the right shape: two letters and three of the digits come from the prefix. */
export function teamPan(prefix: string, n: number): string {
  const hash = createHash('sha256').update(prefix).digest();
  const letter = (i: number) => String.fromCharCode(65 + (hash[i]! % 26));
  const digits = String((hash.readUInt16BE(2) % 900) + 100);
  return `ZZ${letter(0)}P${letter(1)}${digits}${n % 10}${letter(4)}`;
}

/**
 * A PAN and a bank account (both pending approval, which counts as present) for the team, except the
 * bank account of the people named: they are the gap the checks must show.
 */
export async function addTeamKyc(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  team: PayrollTeam,
  options: { prefix: string; noBank?: TeamKey[] },
): Promise<void> {
  const db = t.client.db;
  let n = 0;
  const own = teamDigits(options.prefix);
  for (const key of TEAM_KEYS) {
    n += 1;
    const personId = team.fx.persons[key];
    await as(db, team.hr, (s) =>
      proposeIdentifier(s, personId, {
        kind: 'pan',
        value: teamPan(options.prefix, n),
        effectiveFrom: '2026-01-01',
      }),
    );
    if (options.noBank?.includes(key)) continue;
    await as(db, team.hr, (s) =>
      proposeBankAccount(s, personId, {
        accountHolderName: team.fx.names[key],
        bankName: 'Demo Bank',
        ifsc: 'DEMO0000001',
        accountType: 'savings',
        accountNumber: `50${own}${String(n).padStart(2, '0')}`,
        effectiveFrom: '2026-01-01',
      }),
    );
  }
}

/**
 * Removes everything a payroll team made, by its prefix (the append-only tables included: owner, triggers
 * off): runs, adjustments and holds, pay and contribution settings, identifiers, bank accounts and their
 * approvals, then the team itself. Only rows of the team's own entity, seats and people are touched.
 */
export async function removePayrollTeam(
  db: Database,
  orgId: string,
  prefix: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    const entity = sql`(select id from legal_entities where org_id = ${orgId} and code = ${prefix})`;
    const seats = sql`(select id from positions where org_id = ${orgId} and code like ${prefix + '-%'})`;
    const emps = sql`(select id from employments where position_id in ${seats})`;
    const persons = sql`(select person_id from employments where position_id in ${seats})`;
    const groups = sql`(select id from payroll_pay_groups where legal_entity_id in ${entity})`;
    const runs = sql`(select id from payroll_runs where pay_group_id in ${groups})`;
    const records = sql`(select id::text from payroll_adjustments where run_id in ${runs})
      union (select id::text from payroll_holds where run_id in ${runs})
      union (select id::text from payroll_runs where id in ${runs})
      union (select id::text from pay_assignments where employment_id in ${emps})
      union (select id::text from contribution_settings where employment_id in ${emps})
      union (select id::text from person_identifiers where person_id in ${persons})
      union (select id::text from person_bank_accounts where person_id in ${persons})`;
    const requests = sql`(select id from approval_requests where entity_id::text in (${records}))`;
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await tx.execute(sql`delete from ${sql.raw(table)} where request_id in ${requests}`);
    }
    await tx.execute(sql`delete from approval_requests where entity_id::text in (${records})`);
    await tx.execute(
      sql`delete from rule_pins where ref_type = 'payroll.run' and ref_id::text in (select id::text from payroll_runs where id in ${runs})`,
    );
    for (const table of [
      'payroll_variance_reviews',
      'payroll_holds',
      'payroll_adjustments',
      'payroll_run_people',
      'payroll_run_events',
    ]) {
      await tx.execute(sql`delete from ${sql.raw(table)} where run_id in ${runs}`);
    }
    await tx.execute(sql`delete from payroll_runs where id in ${runs}`);
    await tx.execute(sql`delete from payroll_pay_group_versions where pay_group_id in ${groups}`);
    await tx.execute(sql`delete from payroll_pay_groups where id in ${groups}`);
    await tx.execute(sql`delete from pay_assignments where employment_id in ${emps}`);
    await tx.execute(sql`delete from contribution_settings where employment_id in ${emps}`);
    await tx.execute(sql`delete from person_identifiers where person_id in ${persons}`);
    await tx.execute(sql`delete from person_bank_accounts where person_id in ${persons}`);
  });
  await removeTeamFixture(db, orgId, prefix);
}
