import { and, eq, sql, type SQL } from '@solarhr/db/orm';
import { approvalRequests, employments, people, type Executor } from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  ConflictError,
  hasPermission,
  NotFoundError,
  submitForApproval,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { orgs } from '@solarhr/db';
import { now } from './clock';

export const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export function requireDate(value: string, code = 'errors.compensation.badDate'): string {
  if (!isoDate.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))
    throw new ValidationError(code);
  return value;
}

export function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export async function orgToday(ex: Executor, orgId: string): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', now());
}

export function requirePermission(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

export function cleanReason(reason: string | undefined, min = 5): string {
  const text = (reason ?? '').trim();
  if (text.length < min || text.length > 200)
    throw new ValidationError('errors.compensation.reasonRequired');
  return text;
}

/** A positive whole number of paise given as text (the transport never carries bigint). */
export function parsePaise(value: string | bigint, code = 'errors.compensation.badAmount'): bigint {
  if (typeof value === 'bigint') {
    if (value <= 0n) throw new ValidationError(code);
    return value;
  }
  if (!/^\d{1,15}$/.test(value)) throw new ValidationError(code);
  const paise = BigInt(value);
  if (paise <= 0n) throw new ValidationError(code);
  return paise;
}

export interface EmploymentFacts {
  employmentId: string;
  personId: string;
  personName: string;
  startDate: string;
  endDate: string | null;
  employeeCode: string | null;
  positionId: string;
  positionCode: string;
  title: string;
  departmentId: string;
  legalEntityId: string | null;
  entityCode: string | null;
  gradeId: string;
  gradeCode: string;
  gradeLabel: string;
  /** State of the seat's location (falling back to the legal entity's state). */
  stateCode: string | null;
  dateOfBirth: string | null;
}

interface FactsRow extends Record<string, unknown> {
  employment_id: string;
  person_id: string;
  full_name: string;
  start_date: string;
  end_date: string | null;
  employee_code: string | null;
  position_id: string;
  position_code: string;
  title: string;
  department_id: string;
  legal_entity_id: string | null;
  entity_code: string | null;
  grade_id: string;
  grade_code: string;
  grade_label: string;
  state_code: string | null;
  date_of_birth: string | null;
}

const toFacts = (r: FactsRow): EmploymentFacts => ({
  employmentId: r.employment_id,
  personId: r.person_id,
  personName: r.full_name,
  startDate: r.start_date,
  endDate: r.end_date,
  employeeCode: r.employee_code,
  positionId: r.position_id,
  positionCode: r.position_code,
  title: r.title,
  departmentId: r.department_id,
  legalEntityId: r.legal_entity_id,
  entityCode: r.entity_code,
  gradeId: r.grade_id,
  gradeCode: r.grade_code,
  gradeLabel: r.grade_label,
  stateCode: r.state_code,
  dateOfBirth: r.date_of_birth,
});

/**
 * Who and where an employment is on a date: the person, the seat's grade, department, legal
 * entity and work state read from the position version in force (so a promotion moves the grade
 * with it). Out-of-scope employments are "not found", never "forbidden".
 */
export async function employmentFacts(
  s: ScopedSession,
  employmentId: string,
  asOf: string,
  permission: string,
): Promise<EmploymentFacts> {
  const cond = await personCondition(s, permission);
  const rows = await factsQuery(s, cond, sql`e.id = ${employmentId}::uuid`, asOf);
  if (!rows[0]) throw new NotFoundError();
  return toFacts(rows[0]);
}

/** Facts of every employment of the persons the actor may reach with `permission`. */
export async function employmentFactsList(
  s: ScopedSession,
  asOf: string,
  permission: string,
  extra?: SQL,
): Promise<EmploymentFacts[]> {
  const cond = await personCondition(s, permission);
  const rows = await factsQuery(s, cond, extra ?? sql`true`, asOf);
  return rows.map(toFacts);
}

async function factsQuery(s: ScopedSession, cond: SQL, extra: SQL, asOf: string) {
  // `svc` is the first day of continuous service: after a seat move the live row's own start only
  // says since when the person has held the seat, and the earlier seats are closed rows naming it.
  const ref = sql`(case when svc.since > ${asOf}::date then svc.since
                        else least(coalesce(e.end_date, ${asOf}::date), ${asOf}::date) end)`;
  const result = await s.tx.execute<FactsRow>(sql`
    select e.id as employment_id, e.person_id, people.full_name,
           svc.since::text as start_date, e.end_date::text as end_date,
           d.employee_code, pos.id as position_id, pos.code as position_code, v.title,
           v.department_id, v.legal_entity_id, le.code as entity_code,
           g.id as grade_id, g.code as grade_code, g.label as grade_label,
           coalesce(loc.state_code, le.state_code) as state_code,
           pd.date_of_birth::text as date_of_birth
      from employments e
      join people on people.id = e.person_id
      cross join lateral (
        select coalesce(min(h.start_date), e.start_date) as since
          from employments h where h.continued_by_employment_id = e.id) svc
      left join employments past
        on past.continued_by_employment_id = e.id
       and past.start_date <= ${ref} and past.end_date >= ${ref}
      join positions pos on pos.id = coalesce(past.position_id, e.position_id)
      join position_versions v
        on v.position_id = pos.id and v.org_id = e.org_id
       and v.effective_from <= ${ref}
       and (v.effective_to is null or v.effective_to >= ${ref})
      join grades g on g.id = v.grade_id
      left join legal_entities le on le.id = v.legal_entity_id
      left join locations loc on loc.id = v.location_id
      left join employment_details d on d.employment_id = e.id
      left join person_details pd on pd.person_id = e.person_id
     where e.org_id = ${s.actor.orgId}::uuid and e.continued_by_employment_id is null
       and ${extra} and ${cond}
     order by people.full_name, e.start_date desc`);
  return result.rows;
}

/** Condition over `employments` for the persons in scope for `permission`. */
export async function employmentScope(s: ScopedSession, permission: string): Promise<SQL> {
  const cond = await personCondition(s, permission);
  return sql`${employments.personId} in (select ${people.id} from ${people} where ${cond})`;
}

/** The approval request deciding each record (latest first), keyed by entity id. */
export async function approvalIdsFor(
  s: ScopedSession,
  entityType: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (ids.length === 0) return map;
  const rows = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, entityType),
        sql`${approvalRequests.entityId} in (${sql.join(
          ids.map((i) => sql`${i}`),
          sql`, `,
        )})`,
      ),
    )
    .orderBy(approvalRequests.createdAt);
  for (const row of rows) map.set(row.entityId, row.id);
  return map;
}

/**
 * Sends a record to the approval engine. Titles carry the kind of change and the person's name,
 * never an amount; a name the engine's guard takes for a number is replaced by the verb alone.
 */
export async function submitChange(
  s: ScopedSession,
  input: {
    entityType: string;
    entityId: string;
    verb: string;
    name?: string | undefined;
    facts?: Record<string, string>;
  },
) {
  const send = (title: string) =>
    submitForApproval(s, {
      entityType: input.entityType,
      entityId: input.entityId,
      makerId: s.actor.userId!,
      title: title.slice(0, 200),
      facts: input.facts ?? {},
    });
  try {
    return await send(input.name ? `${input.verb}: ${input.name}` : input.verb);
  } catch (error) {
    if (
      error instanceof ValidationError &&
      error.code === 'errors.notifications.sensitiveContent'
    ) {
      return send(input.verb);
    }
    throw error;
  }
}

export function personFacts(f: EmploymentFacts): Record<string, string> {
  return {
    subjectId: f.personId,
    ...(f.legalEntityId ? { legalEntityId: f.legalEntityId } : {}),
    departmentId: f.departmentId,
  };
}

/**
 * Ends the approved rows of one key that are still open on `newFrom` (the day before), and refuses
 * when an approved row already starts on or after it: a new row always continues the line.
 */
export async function closeCurrent(
  tx: Executor,
  table: string,
  keyColumn: string,
  keyValue: string,
  newFrom: string,
  by: string | null,
  orgId: string,
): Promise<void> {
  const rows = await tx.execute<{
    id: string;
    effective_from: string;
    effective_to: string | null;
  }>(
    sql`select id, effective_from::text as effective_from, effective_to::text as effective_to
          from ${sql.identifier(table)}
         where org_id = ${orgId}::uuid and ${sql.identifier(keyColumn)} = ${keyValue}::uuid
           and status in ('active', 'superseded')
           and (effective_to is null or effective_to >= ${newFrom}::date)`,
  );
  for (const row of rows.rows) {
    if (row.effective_from >= newFrom) throw new ConflictError('errors.compensation.overlap');
    await tx.execute(
      sql`update ${sql.identifier(table)}
             set status = 'superseded', effective_to = ${dayBefore(newFrom)}::date,
                 updated_by = ${by}::uuid, updated_at = now()
           where id = ${row.id}::uuid`,
    );
  }
}

/** The person the signed-in login is, or null. */
export async function ownPersonId(s: ScopedSession): Promise<string | null> {
  if (!s.actor.userId) return null;
  const [row] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  return row?.id ?? null;
}
