import { and, eq, sql } from '@solarhr/db/orm';
import {
  assetClearances,
  assetHandovers,
  assetHoldings,
  assetReports,
  assets,
  orgs,
  people,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  defineResource,
  getFieldCipher,
  grantsFor,
  NotFoundError,
  ScopedSession,
  systemActor,
  type Actor,
  type Grant,
} from '@solarhr/core';
import { assetsPermissions as p } from './permissions';

const rw = (read: string, write: string) => ({
  read,
  create: write,
  update: write,
  delete: write,
});
const register = rw(p['assets.register.read'], p['assets.register.manage']);

export const assetsResource = defineResource({
  type: 'assets.asset',
  table: assets,
  permissions: register,
  scope: {
    entity: assets.legalEntityId,
    department: assets.departmentId,
    subject: assets.custodianPersonId,
  },
});
export const handoversResource = defineResource({
  type: 'assets.handover',
  table: assetHandovers,
  permissions: register,
  scope: {
    entity: assetHandovers.legalEntityId,
    department: assetHandovers.departmentId,
    subject: assetHandovers.personId,
  },
});
export const holdingsResource = defineResource({
  type: 'assets.holding',
  table: assetHoldings,
  permissions: register,
  scope: {
    entity: assetHoldings.legalEntityId,
    department: assetHoldings.departmentId,
    subject: assetHoldings.personId,
  },
});
export const reportsResource = defineResource({
  type: 'assets.report',
  table: assetReports,
  permissions: register,
  scope: {
    entity: assetReports.legalEntityId,
    department: assetReports.departmentId,
    subject: assetReports.personId,
  },
});
export const clearancesResource = defineResource({
  type: 'assets.clearance',
  table: assetClearances,
  permissions: rw(p['assets.recovery.read'], p['assets.recovery.prepare']),
  scope: {
    entity: assetClearances.legalEntityId,
    department: assetClearances.departmentId,
    subject: assetClearances.personId,
  },
});
/** A system session on the same transaction, for what a person's permissions do not cover. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());

const grant = (permission: string): Grant => ({
  permission,
  scopeType: 'all',
  scopeRef: null,
  departmentIds: [],
  roleKey: 'assets',
});

/** The same person with extra grants for work already checked, so trails still name them. */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  const actor: Actor = { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] };
  return new ScopedSession(s.tx, actor, getFieldCipher());
}

export const SIGNING_GRANTS = [
  'documents.document.read',
  'documents.document.upload',
  'esign.request.create',
  'esign.request.read',
] as const;

/** Catalogue work (types, kits) is organisation-wide. */
export function requireOrgWide(s: ScopedSession, permission: string): void {
  if (!grantsFor(s.actor, permission).some((g) => g.scopeType === 'all'))
    throw new AccessDeniedError();
}

export function requireUser(s: ScopedSession): string {
  if (s.actor.userType !== 'staff' || !s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

/** The organisation's date in its own time zone: the only "today" the services use. */
export async function orgToday(ex: Executor, orgId: string, at: Date = new Date()) {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at);
}

export interface PersonSeat {
  personId: string;
  fullName: string;
  userId: string | null;
  employmentId: string | null;
  positionId: string | null;
  title: string | null;
  designationId: string | null;
  gradeId: string | null;
  departmentId: string | null;
  departmentName: string | null;
  legalEntityId: string | null;
  employeeCode: string | null;
  exitDate: string | null;
}

/** Where a person sits on a date (the latest seat when they have left). No permission check. */
export async function seatOfPerson(
  s: ScopedSession,
  personId: string,
  asOf: string,
): Promise<PersonSeat> {
  const result = await s.tx.execute<Record<string, string | null>>(sql`
    select p.id, p.full_name, p.user_id, live.id as employment_id, e.position_id, v.title,
           v.designation_id, v.grade_id, v.department_id, d.name as department_name,
           v.legal_entity_id, ed.employee_code,
           coalesce(ed.exit_date, live.end_date)::text as exit_date
      from people p
      left join lateral (
        select * from employments x
         where x.person_id = p.id and x.org_id = p.org_id
         order by (x.start_date <= ${asOf}::date) desc, x.start_date desc limit 1) e on true
      left join lateral (
        select * from position_versions y
         where y.position_id = e.position_id and y.org_id = p.org_id
         order by (y.effective_from <= greatest(e.start_date, least(coalesce(e.end_date, ${asOf}::date), ${asOf}::date))) desc,
                  y.effective_from desc limit 1) v on true
      left join departments d on d.id = v.department_id
      -- A seat period closed by a move is not an exit: the employment carries on in the row that
      -- continued it, which also holds the code and the exit date.
      left join employments live
        on live.id = coalesce(e.continued_by_employment_id, e.id) and live.org_id = p.org_id
      left join employment_details ed on ed.employment_id = live.id
     where p.org_id = ${s.actor.orgId}::uuid and p.id = ${personId}::uuid`);
  const row = result.rows[0];
  if (!row) throw new NotFoundError();
  return {
    personId: row.id!,
    fullName: row.full_name!,
    userId: row.user_id ?? null,
    employmentId: row.employment_id ?? null,
    positionId: row.position_id ?? null,
    title: row.title ?? null,
    designationId: row.designation_id ?? null,
    gradeId: row.grade_id ?? null,
    departmentId: row.department_id ?? null,
    departmentName: row.department_name ?? null,
    legalEntityId: row.legal_entity_id ?? null,
    employeeCode: row.employee_code ?? null,
    exitDate: row.exit_date ?? null,
  };
}

/** The person record of the signed-in user, or null. */
export async function myPersonId(s: ScopedSession): Promise<string | null> {
  if (!s.actor.userId) return null;
  const [row] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  return row?.id ?? null;
}

/** Whether the actor's scope for `permission` covers the seat of a person. */
export async function coversPerson(
  s: ScopedSession,
  permission: string,
  seat: PersonSeat,
): Promise<boolean> {
  return s.allows(holdingsResource, permission, {
    orgId: s.actor.orgId,
    legalEntityId: seat.legalEntityId,
    departmentId: seat.departmentId,
    personId: seat.personId,
  });
}

/** Staff accounts whose role grants `permission` on `date`: who reminders go to. */
export async function usersGranted(
  s: ScopedSession,
  permission: string,
  date: string,
): Promise<string[]> {
  const wildcard = `${permission.split('.')[0]}.*`;
  const result = await s.tx.execute<{ id: string }>(sql`
    select distinct a.user_id as id
      from role_assignments a
      join role_permissions rp on rp.role_id = a.role_id and rp.org_id = a.org_id
      join users u on u.id = a.user_id
     where a.org_id = ${s.actor.orgId}::uuid and u.status = 'active' and a.scope_type = 'all'
       and rp.scope_limit is null
       and rp.permission in (${permission}, ${wildcard}, '*')
       and a.effective_from <= ${date}::date
       and (a.effective_to is null or a.effective_to >= ${date}::date)`);
  return result.rows.map((r) => r.id);
}
