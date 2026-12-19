import { and, eq, sql } from '@solarhr/db/orm';
import {
  attendancePunches,
  employmentDetails,
  employments,
  grades,
  legalEntities,
  locations,
  people,
  periodCloseSettings,
  positions,
  positionVersions,
  departments,
  type Database,
} from '@solarhr/db';
import { zonedMs } from '@solarhr/module-attendance/client';

/*
 * A test team: a legal entity of its own, a three-level reporting line of seats, invented people and
 * a cycle for the entity, all under a prefix of their own so no other package's data can match them
 * and cleanup finds exactly what was made. Used by this package's database and browser tests (never
 * by product code). The cycle is the invented demo one (26th to 25th).
 *
 *   director ─ head ─ lead ─ asha, bala, chetan (joins inside the period)
 *                 └─ (a vacant seat) ─ dev
 */

export const TEAM_KEYS = ['director', 'head', 'lead', 'asha', 'bala', 'chetan', 'dev'] as const;
export type TeamKey = (typeof TEAM_KEYS)[number];

export interface TeamFixture {
  prefix: string;
  entityId: string;
  departmentId: string;
  /** Seat (position) id by person key; `vacant` is the empty seat above `dev`. */
  seats: Record<TeamKey | 'vacant', string>;
  persons: Record<TeamKey, string>;
  names: Record<TeamKey, string>;
}

export interface TeamOptions {
  /** Seat codes `<prefix>-0001..`, entity code `<prefix>`. */
  prefix: string;
  /** First day of the joiner's employment (default inside the 26 Sep to 25 Oct 2026 period). */
  joinerStart?: string;
  /** Grade codes: managers and staff (staff default to the demo grade that earns overtime). */
  managerGrade?: string;
  staffGrade?: string;
}

export const TEST_PERIOD = { from: '2026-09-26', to: '2026-10-25', cutOff: '2026-10-30' } as const;

const NAMES: Record<TeamKey, string> = {
  director: 'Meera Rao Demo-Close',
  head: 'Hari Kumar Demo-Close',
  lead: 'Lata Shah Demo-Close',
  asha: 'Asha Pillai Demo-Close',
  bala: 'Bala Menon Demo-Close',
  chetan: 'Chetan Iyer Demo-Close',
  dev: 'Dev Anand Demo-Close',
};

export function teamNames(): Record<TeamKey, string> {
  return { ...NAMES };
}

export async function createTeamFixture(
  db: Database,
  orgId: string,
  options: TeamOptions,
): Promise<TeamFixture> {
  const { prefix } = options;
  const [department] = await db
    .select({ id: departments.id })
    .from(departments)
    .where(eq(departments.orgId, orgId))
    .orderBy(departments.code)
    .limit(1);
  const [location] = await db
    .select({ id: locations.id, stateCode: locations.stateCode })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), sql`${locations.stateCode} is not null`))
    .orderBy(locations.code)
    .limit(1);
  const gradeId = async (code: string) =>
    (
      await db
        .select({ id: grades.id })
        .from(grades)
        .where(and(eq(grades.orgId, orgId), eq(grades.code, code)))
    )[0]!.id;
  const managerGrade = await gradeId(options.managerGrade ?? 'L3');
  const staffGrade = await gradeId(options.staffGrade ?? 'L7');

  const [entity] = await db
    .insert(legalEntities)
    .values({
      orgId,
      code: prefix,
      legalName: `${prefix} Demo Close Private Limited`,
      addressLine1: '1 Demo Road',
      city: 'Pune',
      stateCode: location!.stateCode ?? 'MH',
      pincode: '411001',
    })
    .returning({ id: legalEntities.id });
  await db.insert(periodCloseSettings).values({
    orgId,
    legalEntityId: entity!.id,
    effectiveFrom: '2026-01-26',
    startDay: 26,
    cutOffDays: 5,
    reminderDays: [3, 1, 0],
  });

  let n = 0;
  const seat = async (title: string, grade: string, reportsTo: string | null): Promise<string> => {
    n += 1;
    const [position] = await db
      .insert(positions)
      .values({ orgId, code: `${prefix}-${String(n).padStart(4, '0')}` })
      .returning({ id: positions.id });
    await db.insert(positionVersions).values({
      orgId,
      positionId: position!.id,
      effectiveFrom: '2020-01-01',
      status: 'active',
      title,
      departmentId: department!.id,
      gradeId: grade,
      legalEntityId: entity!.id,
      locationId: location!.id,
      reportsToPositionId: reportsTo,
      changeReason: 'Demo close team',
    });
    return position!.id;
  };
  const seats = {} as TeamFixture['seats'];
  seats.director = await seat('Operations Director', managerGrade, null);
  seats.head = await seat('Operations Head', managerGrade, seats.director);
  seats.lead = await seat('Site Lead', managerGrade, seats.head);
  seats.vacant = await seat('Shift Supervisor (vacant)', managerGrade, seats.head);
  seats.asha = await seat('Technician', staffGrade, seats.lead);
  seats.bala = await seat('Technician', staffGrade, seats.lead);
  seats.chetan = await seat('Technician', staffGrade, seats.lead);
  seats.dev = await seat('Technician', staffGrade, seats.vacant);

  const persons = {} as TeamFixture['persons'];
  for (const key of TEAM_KEYS) {
    const [person] = await db
      .insert(people)
      .values({ orgId, fullName: NAMES[key] })
      .returning({ id: people.id });
    persons[key] = person!.id;
    const start = key === 'chetan' ? (options.joinerStart ?? '2026-10-12') : '2020-01-01';
    const [employment] = await db
      .insert(employments)
      .values({ orgId, personId: person!.id, positionId: seats[key], startDate: start })
      .returning({ id: employments.id });
    await db.insert(employmentDetails).values({
      orgId,
      employmentId: employment!.id,
      employeeCode: `${prefix}${String(TEAM_KEYS.indexOf(key) + 1).padStart(3, '0')}`,
      dateOfJoining: start,
      employmentType: 'permanent',
    });
  }
  return {
    prefix,
    entityId: entity!.id,
    departmentId: department!.id,
    seats,
    persons,
    names: NAMES,
  };
}

const TZ = 'Asia/Kolkata';
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, TZ));

/** Adds one in and one out punch for a day (system punches with a stable key, so a repeat adds nothing). */
export async function addWorkedDay(
  db: Database,
  orgId: string,
  personId: string,
  date: string,
  from = '09:00',
  to = '18:00',
): Promise<void> {
  for (const [direction, hhmm] of [
    ['in', from],
    ['out', to],
  ] as const) {
    await db
      .insert(attendancePunches)
      .values({
        orgId,
        personId,
        punchedAt: ist(date, hhmm),
        direction,
        kind: 'office',
        source: 'system',
        idempotencyKey: `wp21:${personId}:${date}:${direction}`,
      })
      .onConflictDoNothing();
  }
}

/**
 * The working days of the invented demo roster between two dates: every day except Sundays, the
 * second and fourth Saturdays (the demo weekly-off pattern) and the holidays given.
 */
export function workingDays(from: string, to: string, holidays: readonly string[] = []): string[] {
  const out: string[] = [];
  for (
    let d = new Date(`${from}T00:00:00Z`);
    d <= new Date(`${to}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    const date = d.toISOString().slice(0, 10);
    const weekday = d.getUTCDay();
    const week = Math.ceil(d.getUTCDate() / 7);
    if (weekday === 0) continue;
    if (weekday === 6 && (week === 2 || week === 4)) continue;
    if (holidays.includes(date)) continue;
    out.push(date);
  }
  return out;
}

/**
 * Removes everything a fixture made, by its prefix, as the table owner with triggers off (the
 * append-only tables refuse deletes otherwise). Only rows of the fixture's own entity, seats and
 * people are touched.
 */
export async function removeTeamFixture(
  db: Database,
  orgId: string,
  prefix: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    const entity = sql`(select id from legal_entities where org_id = ${orgId} and code = ${prefix})`;
    const seats = sql`(select id from positions where org_id = ${orgId} and code like ${prefix + '-%'})`;
    const mine = sql`(select e.person_id from employments e where e.position_id in ${seats})`;
    const requests = sql`(select id from period_close_requests where period_id in (select id from period_close_periods where legal_entity_id in ${entity}))`;
    const overtime = sql`(select id from period_close_overtime where person_id in ${mine})`;
    const adjustments = sql`(select id from period_close_adjustments where person_id in ${mine})`;
    const entityIds = sql`(${requests}) union (${overtime}) union (${adjustments})`;
    // Leave, attendance and approvals of these people.
    await tx.execute(
      sql`delete from approval_actions where request_id in (select id from approval_requests where entity_id in (select id from leave_requests where person_id in ${mine}) or entity_id in (select id from attendance_regularisations where person_id in ${mine}) or entity_id in (select id from attendance_holiday_claims where person_id in ${mine}) or entity_id in (${entityIds}))`,
    );
    await tx.execute(
      sql`delete from approval_assignments where request_id in (select id from approval_requests where entity_id in (select id from leave_requests where person_id in ${mine}) or entity_id in (select id from attendance_regularisations where person_id in ${mine}) or entity_id in (select id from attendance_holiday_claims where person_id in ${mine}) or entity_id in (${entityIds}))`,
    );
    await tx.execute(
      sql`delete from approval_request_steps where request_id in (select id from approval_requests where entity_id in (select id from leave_requests where person_id in ${mine}) or entity_id in (select id from attendance_regularisations where person_id in ${mine}) or entity_id in (select id from attendance_holiday_claims where person_id in ${mine}) or entity_id in (${entityIds}))`,
    );
    await tx.execute(
      sql`delete from approval_requests where entity_id in (select id from leave_requests where person_id in ${mine}) or entity_id in (select id from attendance_regularisations where person_id in ${mine}) or entity_id in (select id from attendance_holiday_claims where person_id in ${mine}) or entity_id in (${entityIds})`,
    );
    for (const table of [
      'period_close_snapshot_uses',
      'period_close_snapshot_people',
      'period_close_snapshots',
    ]) {
      await tx.execute(
        sql.raw(
          `delete from ${table} where period_id in (select id from period_close_periods where legal_entity_id in (select id from legal_entities where org_id = '${orgId}' and code = '${prefix}'))`,
        ),
      );
    }
    for (const table of [
      'period_close_overtime_runs',
      'period_close_reminders',
      'period_close_confirmations',
      'period_close_signoffs',
      'period_close_send_backs',
      'period_close_overtime',
      'period_close_adjustments',
      'period_close_requests',
    ]) {
      await tx.execute(
        sql.raw(
          `delete from ${table} where period_id in (select id from period_close_periods where legal_entity_id in (select id from legal_entities where org_id = '${orgId}' and code = '${prefix}'))`,
        ),
      );
    }
    await tx.execute(sql`delete from period_close_periods where legal_entity_id in ${entity}`);
    await tx.execute(sql`delete from period_close_settings where legal_entity_id in ${entity}`);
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
      'attendance_regularisations',
    ]) {
      await tx.execute(sql`delete from ${sql.raw(table)} where person_id in ${mine}`);
    }
    await tx.execute(sql`delete from leave_requests where person_id in ${mine}`);
    await tx.execute(
      sql`delete from employment_details where employment_id in (select id from employments where position_id in ${seats})`,
    );
    const gone = await tx.execute<{ person_id: string }>(
      sql`delete from employments where position_id in ${seats} returning person_id`,
    );
    const ids = gone.rows.map((r) => r.person_id);
    if (ids.length > 0) {
      const list = sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      await tx.execute(sql`delete from person_details where person_id in (${list})`);
      await tx.execute(sql`delete from people where id in (${list})`);
    }
    await tx.execute(sql`delete from position_versions where position_id in ${seats}`);
    await tx.execute(
      sql`delete from positions where org_id = ${orgId} and code like ${prefix + '-%'}`,
    );
    await tx.execute(sql`delete from legal_entities where org_id = ${orgId} and code = ${prefix}`);
  });
}

export interface ChainFixture {
  prefix: string;
  entityId: string;
  /** Managers from the top down: each confirms the next (and the last confirms the employee). */
  managers: { personId: string; name: string }[];
  employee: { personId: string; name: string };
}

const CHAIN_NAMES = [
  'Ira Kulkarni',
  'Jai Bhatt',
  'Kiran Das',
  'Leela Nair',
  'Manav Joshi',
  'Neha Reddy',
  'Omar Sheikh',
  'Pia Verma',
];

/**
 * A reporting line `levels` managers deep (each with a login-ready person) above one employee, in a legal
 * entity of its own with the demo cycle: for screens that must survive a deep organisation. Names end in
 * "Demo-Close" so `removeTeamFixture` finds them.
 */
export async function createChainFixture(
  db: Database,
  orgId: string,
  options: { prefix: string; levels: number; grade?: string },
): Promise<ChainFixture> {
  const { prefix, levels } = options;
  const [department] = await db
    .select({ id: departments.id })
    .from(departments)
    .where(eq(departments.orgId, orgId))
    .orderBy(departments.code)
    .limit(1);
  const [location] = await db
    .select({ id: locations.id, stateCode: locations.stateCode })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), sql`${locations.stateCode} is not null`))
    .orderBy(locations.code)
    .limit(1);
  const [grade] = await db
    .select({ id: grades.id })
    .from(grades)
    .where(and(eq(grades.orgId, orgId), eq(grades.code, options.grade ?? 'L4')));
  const [entity] = await db
    .insert(legalEntities)
    .values({
      orgId,
      code: prefix,
      legalName: `${prefix} Demo Close Chain Private Limited`,
      addressLine1: '2 Demo Road',
      city: 'Pune',
      stateCode: location!.stateCode ?? 'MH',
      pincode: '411001',
    })
    .returning({ id: legalEntities.id });
  await db.insert(periodCloseSettings).values({
    orgId,
    legalEntityId: entity!.id,
    effectiveFrom: '2026-01-26',
    startDay: 26,
    cutOffDays: 5,
    reminderDays: [3, 1, 0],
  });
  let parent: string | null = null;
  const people_: { personId: string; name: string }[] = [];
  for (let i = 0; i <= levels; i += 1) {
    const name =
      i < levels ? `${CHAIN_NAMES[i % CHAIN_NAMES.length]} Demo-Close` : 'Quinn Rao Demo-Close';
    const [position] = await db
      .insert(positions)
      .values({ orgId, code: `${prefix}-${String(i + 1).padStart(4, '0')}` })
      .returning({ id: positions.id });
    await db.insert(positionVersions).values({
      orgId,
      positionId: position!.id,
      effectiveFrom: '2020-01-01',
      status: 'active',
      title: i < levels ? `Level ${i + 1} manager` : 'Technician',
      departmentId: department!.id,
      gradeId: grade!.id,
      legalEntityId: entity!.id,
      locationId: location!.id,
      reportsToPositionId: parent,
      changeReason: 'Demo close chain',
    });
    const [person] = await db
      .insert(people)
      .values({ orgId, fullName: name })
      .returning({ id: people.id });
    const [employment] = await db
      .insert(employments)
      .values({ orgId, personId: person!.id, positionId: position!.id, startDate: '2020-01-01' })
      .returning({ id: employments.id });
    await db.insert(employmentDetails).values({
      orgId,
      employmentId: employment!.id,
      employeeCode: `${prefix}${String(i + 1).padStart(3, '0')}`,
      dateOfJoining: '2020-01-01',
      employmentType: 'permanent',
    });
    people_.push({ personId: person!.id, name });
    parent = position!.id;
  }
  return {
    prefix,
    entityId: entity!.id,
    managers: people_.slice(0, levels),
    employee: people_[levels]!,
  };
}
