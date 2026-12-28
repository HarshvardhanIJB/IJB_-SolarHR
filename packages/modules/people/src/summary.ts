import { sql, type SQL } from '@solarhr/db/orm';
import { type ScopedSession } from '@solarhr/core';
import { maskPhone } from '@solarhr/module-org';
import { today } from './scope';

/*
 * One row per person with the job facts everybody who can see the person may see: the seat of the
 * person's latest employment as it was in force today (or on the last / first day for people who
 * left / have not joined), the employee code and the manager. This is the reduced field set; the
 * full profile adds sections around it.
 */

export type PersonStatus = 'active' | 'joining' | 'exited' | 'no_employment';

export interface PersonSummary {
  personId: string;
  fullName: string;
  workEmail: string | null;
  /** Masked unless the viewer may see contact data. */
  phone: string | null;
  employmentId: string | null;
  positionId: string | null;
  positionCode: string | null;
  employeeCode: string | null;
  title: string | null;
  departmentId: string | null;
  department: string | null;
  gradeId: string | null;
  grade: string | null;
  gradeRank: number | null;
  legalEntityId: string | null;
  entity: string | null;
  locationId: string | null;
  location: string | null;
  startDate: string | null;
  endDate: string | null;
  dateOfJoining: string | null;
  employmentType: string | null;
  confirmationDate: string | null;
  contractEndDate: string | null;
  exitDate: string | null;
  status: PersonStatus;
  managerPersonId: string | null;
  managerName: string | null;
  managerTitle: string | null;
  userId: string | null;
}

/**
 * A summary as a `people.profile.basic.read` holder gets it: no contact data and nothing of the
 * terms of employment (the kind of contract, when it was confirmed, when it ends). The joining date
 * and the last day stay: the directory, the team calendar and the reports show them to every reader.
 */
export function reducedSummary<T extends Omit<PersonSummary, 'userId'>>(summary: T): T {
  return {
    ...summary,
    phone: null,
    employmentType: null,
    confirmationDate: null,
    contractEndDate: null,
  };
}

interface Row extends Record<string, unknown> {
  person_id: string;
  full_name: string;
  work_email: string | null;
  phone: string | null;
  user_id: string | null;
  employment_id: string | null;
  position_id: string | null;
  position_code: string | null;
  start_date: string | null;
  end_date: string | null;
  title: string | null;
  department_id: string | null;
  department: string | null;
  grade_id: string | null;
  grade: string | null;
  grade_rank: number | null;
  legal_entity_id: string | null;
  entity: string | null;
  location_id: string | null;
  location: string | null;
  reports_to_position_id: string | null;
  employee_code: string | null;
  date_of_joining: string | null;
  employment_type: string | null;
  confirmation_date: string | null;
  contract_end_date: string | null;
  exit_date: string | null;
}

/**
 * Summaries of the people matching `condition` (a condition over `people`, from `personCondition`),
 * ordered by name. `contact` says whether phone numbers may be shown unmasked.
 */
export async function loadSummaries(
  s: ScopedSession,
  condition: SQL,
  options: { contact?: boolean; ids?: readonly string[] } = {},
): Promise<PersonSummary[]> {
  const orgId = s.actor.orgId;
  const asOf = await today(s.tx, orgId);
  const ref = sql`(case when e.start_date > ${asOf}::date then e.start_date
                        else least(coalesce(e.end_date, ${asOf}::date), ${asOf}::date) end)`;
  const idFilter =
    options.ids && options.ids.length > 0
      ? sql` and people.id in (${sql.join(
          options.ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`
      : options.ids
        ? sql` and false`
        : sql``;
  const result = await s.tx.execute<Row>(sql`
    select people.id as person_id, people.full_name, people.work_email, people.phone, people.user_id,
           e.id as employment_id, e.position_id, pos.code as position_code,
           e.start_date::text as start_date, e.end_date::text as end_date,
           v.title, v.department_id, d.name as department, v.grade_id, g.code as grade, g.rank as grade_rank,
           v.legal_entity_id, le.code as entity, v.location_id, l.name as location,
           v.reports_to_position_id,
           ed.employee_code, ed.date_of_joining::text as date_of_joining, ed.employment_type::text as employment_type,
           ed.confirmation_date::text as confirmation_date,
           ed.contract_end_date::text as contract_end_date, ed.exit_date::text as exit_date
      from people
      left join lateral (
        select * from employments x where x.person_id = people.id and x.org_id = people.org_id
         order by x.start_date desc limit 1
      ) e on true
      left join positions pos on pos.id = e.position_id
      left join position_versions v
        on v.position_id = e.position_id and v.org_id = people.org_id
       and v.effective_from <= ${ref} and (v.effective_to is null or v.effective_to >= ${ref})
      left join departments d on d.id = v.department_id
      left join grades g on g.id = v.grade_id
      left join legal_entities le on le.id = v.legal_entity_id
      left join locations l on l.id = v.location_id
      left join employment_details ed on ed.employment_id = e.id
     where ${condition}${idFilter}
     order by lower(people.full_name), people.id`);

  // Managers: the reporting seat's holder today, passing over vacant seats up the line.
  const managers = await managerIndex(s, asOf);
  return result.rows.map((row) => {
    const exitOn = row.exit_date ?? row.end_date;
    const status: PersonStatus = !row.employment_id
      ? 'no_employment'
      : row.start_date! > asOf
        ? 'joining'
        : exitOn && exitOn < asOf
          ? 'exited'
          : 'active';
    const manager = status === 'active' && row.position_id ? managers.of(row.position_id) : null;
    return {
      personId: row.person_id,
      fullName: row.full_name,
      workEmail: row.work_email,
      phone: options.contact ? row.phone : maskPhone(row.phone),
      employmentId: row.employment_id,
      positionId: row.position_id,
      positionCode: row.position_code,
      employeeCode: row.employee_code,
      title: row.title,
      departmentId: row.department_id,
      department: row.department,
      gradeId: row.grade_id,
      grade: row.grade,
      gradeRank: row.grade_rank,
      legalEntityId: row.legal_entity_id,
      entity: row.entity,
      locationId: row.location_id,
      location: row.location,
      startDate: row.start_date,
      endDate: row.end_date,
      dateOfJoining: row.date_of_joining,
      employmentType: row.employment_type,
      confirmationDate: row.confirmation_date,
      contractEndDate: row.contract_end_date,
      exitDate: row.exit_date,
      status,
      managerPersonId: manager?.personId ?? null,
      managerName: manager?.name ?? null,
      managerTitle: manager?.title ?? null,
      userId: row.user_id,
    };
  });
}

interface SeatRow extends Record<string, unknown> {
  position_id: string;
  reports_to: string | null;
  title: string;
  person_id: string | null;
  full_name: string | null;
}

/** Seats as of `asOf` with their holders, to walk reporting lines without a query per person. */
async function managerIndex(s: ScopedSession, asOf: string) {
  const result = await s.tx.execute<SeatRow>(sql`
    select v.position_id, v.reports_to_position_id as reports_to, v.title,
           p.id as person_id, p.full_name
      from position_versions v
      left join employments e
        on e.position_id = v.position_id and e.org_id = v.org_id
       and e.start_date <= ${asOf}::date and (e.end_date is null or e.end_date >= ${asOf}::date)
      left join people p on p.id = e.person_id
     where v.org_id = ${s.actor.orgId}::uuid
       and v.effective_from <= ${asOf}::date and (v.effective_to is null or v.effective_to >= ${asOf}::date)`);
  const seats = new Map(result.rows.map((row) => [row.position_id, row]));
  return {
    of(positionId: string) {
      const seen = new Set<string>([positionId]);
      let cursor = seats.get(positionId)?.reports_to ?? null;
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        const seat = seats.get(cursor);
        if (!seat) return null;
        if (seat.person_id)
          return { personId: seat.person_id, name: seat.full_name!, title: seat.title };
        cursor = seat.reports_to;
      }
      return null;
    },
  };
}
