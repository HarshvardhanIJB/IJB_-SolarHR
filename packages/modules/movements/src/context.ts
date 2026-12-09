import { eq, sql } from '@solarhr/db/orm';
import { movements, orgs, type Executor, type JobSnapshot } from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  defineResource,
  getFieldCipher,
  NotFoundError,
  ScopedSession,
  systemActor,
} from '@solarhr/core';
import { movementPermissions as p } from './permissions';

export const movementsResource = defineResource({
  type: 'movements.move',
  table: movements,
  permissions: {
    read: p['movements.move.read'],
    create: p['movements.move.propose'],
    update: p['movements.move.propose'],
    delete: p['movements.move.propose'],
  },
  scope: {
    entity: movements.legalEntityId,
    department: movements.departmentId,
    subject: movements.personId,
  },
});

export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());

export function requireUser(s: ScopedSession): string {
  if (s.actor.userType !== 'staff' || !s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

export async function orgToday(ex: Executor, orgId: string, at: Date = new Date()) {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at);
}

export interface CurrentJob {
  personId: string;
  personName: string;
  userId: string | null;
  /** The live employment: it keeps its id when the person changes seats. */
  employmentId: string;
  /** Since when the person has held this seat (not the start of service). */
  employmentStart: string;
  /** True when the date falls in a seat the person has since moved out of. */
  earlierSeat: boolean;
  positionId: string;
  legalEntityId: string | null;
  departmentId: string;
  gradeId: string;
  designationId: string | null;
  locationId: string | null;
  title: string;
  reportsToPositionId: string | null;
  employeeCode: string | null;
  exitDate: string | null;
}

/** The job a person holds on a date. "Not found" when they hold none. */
export async function jobOn(s: ScopedSession, personId: string, asOf: string): Promise<CurrentJob> {
  const result = await s.tx.execute<Record<string, string | null>>(sql`
    select p.id as person_id, p.full_name, p.user_id,
           coalesce(e.continued_by_employment_id, e.id) as employment_id,
           e.continued_by_employment_id is not null as earlier_seat,
           e.start_date::text as start_date, e.position_id, v.legal_entity_id, v.department_id,
           v.grade_id, v.designation_id, v.location_id, v.title, v.reports_to_position_id,
           ed.employee_code,
           -- A seat period closed by a move ends the seat, not the employment.
           coalesce(ed.exit_date,
                    case when e.continued_by_employment_id is null then e.end_date end)::text
             as exit_date
      from people p
      join employments e on e.person_id = p.id and e.org_id = p.org_id
       and e.start_date <= ${asOf}::date and (e.end_date is null or e.end_date >= ${asOf}::date)
      join position_versions v on v.position_id = e.position_id and v.org_id = p.org_id
       and v.effective_from <= ${asOf}::date and (v.effective_to is null or v.effective_to >= ${asOf}::date)
      left join employment_details ed
        on ed.employment_id = coalesce(e.continued_by_employment_id, e.id)
     where p.org_id = ${s.actor.orgId}::uuid and p.id = ${personId}::uuid
     order by e.start_date desc limit 1`);
  const row = result.rows[0];
  if (!row) throw new NotFoundError();
  return {
    personId: row.person_id!,
    personName: row.full_name!,
    userId: row.user_id ?? null,
    employmentId: row.employment_id!,
    employmentStart: row.start_date!,
    earlierSeat: String(row.earlier_seat) === 'true' || (row.earlier_seat as unknown) === true,
    positionId: row.position_id!,
    legalEntityId: row.legal_entity_id ?? null,
    departmentId: row.department_id!,
    gradeId: row.grade_id!,
    designationId: row.designation_id ?? null,
    locationId: row.location_id ?? null,
    title: row.title!,
    reportsToPositionId: row.reports_to_position_id ?? null,
    employeeCode: row.employee_code ?? null,
    exitDate: row.exit_date ?? null,
  };
}

/** Names of the seat values on a date, for the screen, the letter and the timeline. */
export async function snapshotOf(
  s: ScopedSession,
  seat: {
    positionId: string;
    title: string;
    designationId: string | null;
    departmentId: string;
    gradeId: string;
    legalEntityId: string | null;
    locationId: string | null;
    reportsToPositionId: string | null;
  },
  asOf: string,
): Promise<JobSnapshot> {
  const result = await s.tx.execute<Record<string, string | null>>(sql`
    select (select code from positions where id = ${seat.positionId}::uuid) as position_code,
           (select name from designations where id = ${seat.designationId}::uuid) as designation,
           (select name from departments where id = ${seat.departmentId}::uuid) as department,
           (select code from grades where id = ${seat.gradeId}::uuid) as grade,
           (select legal_name from legal_entities where id = ${seat.legalEntityId}::uuid) as entity,
           (select name from locations where id = ${seat.locationId}::uuid) as location,
           (select coalesce(mp.full_name, mv.title)
              from position_versions mv
              left join employments me on me.position_id = mv.position_id and me.org_id = mv.org_id
               and me.start_date <= ${asOf}::date and (me.end_date is null or me.end_date >= ${asOf}::date)
              left join people mp on mp.id = me.person_id
             where mv.position_id = ${seat.reportsToPositionId}::uuid
               and mv.effective_from <= ${asOf}::date
               and (mv.effective_to is null or mv.effective_to >= ${asOf}::date)
             limit 1) as manager`);
  const row = result.rows[0]!;
  return {
    positionCode: row.position_code ?? '',
    title: seat.title,
    designation: row.designation ?? null,
    department: row.department ?? '',
    grade: row.grade ?? '',
    entity: row.entity ?? null,
    location: row.location ?? null,
    manager: row.manager ?? null,
  };
}
