import {
  AccessDeniedError,
  businessDate,
  getFieldCipher,
  grantsFor,
  hasPermission,
  ScopedSession,
  type Grant,
} from '@solarhr/core';
import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { orgs, people } from '@solarhr/db';
import { personCondition } from '@solarhr/module-people';
import type { EmploymentKind } from './constants';

export const can = (s: ScopedSession, permission: string) => hasPermission(s.actor, permission);

export function need(s: ScopedSession, permission: string): void {
  if (!can(s, permission)) throw new AccessDeniedError();
}

/** Held for the whole organisation: what a company-wide setting takes. */
export function needOrgWide(s: ScopedSession, permission: string): void {
  if (!grantsFor(s.actor, permission).some((g) => g.scopeType === 'all')) {
    throw new AccessDeniedError();
  }
}

/** Whether a grant of `permission` covers a legal entity (all, or that entity). */
export function coversEntity(s: ScopedSession, permission: string, entityId: string): boolean {
  return grantsFor(s.actor, permission).some(
    (g) => g.scopeType === 'all' || (g.scopeType === 'entity' && g.scopeRef === entityId),
  );
}

/**
 * Whether `permission` reaches a record about these people, or, for one about nobody, of this
 * legal entity. A record with neither takes an organisation-wide grant.
 */
export async function inScope(
  s: ScopedSession,
  permission: string,
  about: { personIds: readonly string[]; legalEntityId: string | null },
): Promise<boolean> {
  const grants = grantsFor(s.actor, permission);
  if (grants.length === 0) return false;
  if (grants.some((g) => g.scopeType === 'all')) return true;
  if (about.personIds.length === 0) {
    return about.legalEntityId !== null && coversEntity(s, permission, about.legalEntityId);
  }
  const reached = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(await personCondition(s, permission), inArray(people.id, [...about.personIds])));
  return reached.length > 0;
}

/** The signed-in user. The vault has no actions of a job's own that need one to be absent. */
export function userOf(s: ScopedSession): string {
  if (!s.actor.userId || !s.actor.active) throw new AccessDeniedError();
  return s.actor.userId;
}

const grant = (permission: string): Grant => ({
  permission,
  scopeType: 'all',
  scopeRef: null,
  departmentIds: [],
  roleKey: 'vault',
});

/**
 * The caller's own session plus only the grants one read needs (the user id stays the actor's, so
 * audit rows name the person). The caller has already been checked against the source module's
 * own permission and scope.
 */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
}

export async function orgToday(s: ScopedSession, now: Date = new Date()): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', now);
}

export const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** The person records that are the signed-in user: as staff, or as the candidate they were. */
export async function myPersonIds(s: ScopedSession): Promise<string[]> {
  const me = s.actor.userId;
  if (!me) return [];
  const result = await s.tx.execute<{ id: string }>(sql`
    select id from people where org_id = ${s.actor.orgId}::uuid and user_id = ${me}::uuid
    union
    select person_id as id from onboarding_cases
     where org_id = ${s.actor.orgId}::uuid and candidate_user_id = ${me}::uuid`);
  return result.rows.map((row) => row.id);
}

export interface Seat {
  personId: string;
  legalEntityId: string | null;
  employmentType: EmploymentKind | null;
  endDate: string | null;
}

/**
 * The seat of each person's latest employment: what decides their legal entity and which checklist
 * applies. People with no employment (someone joining) are not in the result.
 */
export async function seatsOf(
  s: ScopedSession,
  today: string,
  personIds?: readonly string[],
): Promise<Map<string, Seat>> {
  if (personIds && personIds.length === 0) return new Map();
  const only = personIds ? sql`and e.person_id in (${uuidList(personIds)})` : sql``;
  const result = await s.tx.execute<{
    person_id: string;
    legal_entity_id: string | null;
    employment_type: EmploymentKind | null;
    end_date: string | null;
  }>(sql`
    select distinct on (e.person_id)
           e.person_id, v.legal_entity_id, d.employment_type, e.end_date::text as end_date
      from employments e
      left join employment_details d on d.employment_id = e.id and d.org_id = e.org_id
      left join position_versions v
        on v.position_id = e.position_id and v.org_id = e.org_id
       and v.effective_from <= (case when e.start_date > ${today}::date then e.start_date
                                     else least(coalesce(e.end_date, ${today}::date), ${today}::date) end)
       and (v.effective_to is null or v.effective_to >= (case when e.start_date > ${today}::date then e.start_date
                                     else least(coalesce(e.end_date, ${today}::date), ${today}::date) end))
     where e.org_id = ${s.actor.orgId}::uuid and e.continued_by_employment_id is null ${only}
     order by e.person_id, e.start_date desc`);
  return new Map(
    result.rows.map((row) => [
      row.person_id,
      {
        personId: row.person_id,
        legalEntityId: row.legal_entity_id,
        employmentType: row.employment_type,
        endDate: row.end_date,
      },
    ]),
  );
}
