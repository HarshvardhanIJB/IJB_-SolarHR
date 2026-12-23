import { and, desc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import {
  employmentDetails,
  employments,
  orgs,
  people,
  positionVersions,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ScopedSession,
  businessDate,
  getFieldCipher,
  hasPermission,
  systemActor,
  type Grant,
} from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { now as clockNow } from './clock';

/** The system session on the caller's transaction, for derived writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

/**
 * The caller's own session plus only the grants one call needs (the user id stays the actor's, so
 * audit rows name the person). The caller was already checked against this module's permission.
 */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  const grant = (permission: string): Grant => ({
    permission,
    scopeType: 'all',
    scopeRef: null,
    departmentIds: [],
    roleKey: 'incentives',
  });
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
}

export function requirePermission(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

/** The organisation's date now, in its own time zone (never the browser's, never UTC). */
export async function orgToday(
  ex: Executor,
  orgId: string,
  at: Date = clockNow(),
): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at);
}

/** The person linked to the signed-in login. */
export async function ownPerson(
  s: ScopedSession,
): Promise<{ personId: string; fullName: string; userId: string }> {
  if (!s.actor.userId) throw new NotFoundError('errors.incentives.noPerson');
  const [row] = await s.tx
    .select({ id: people.id, fullName: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.userId, s.actor.userId),
        eq(people.active, true),
      ),
    );
  if (!row) throw new NotFoundError('errors.incentives.noPerson');
  return { personId: row.id, fullName: row.fullName, userId: s.actor.userId };
}

/** True when the person is within what the caller may see under `permission`. */
export async function canSeePerson(
  s: ScopedSession,
  personId: string,
  permission: string,
): Promise<boolean> {
  if (!hasPermission(s.actor, permission)) return false;
  const condition = await personCondition(s, permission);
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, eq(people.id, personId)));
  return rows.length > 0;
}

/** The people of `ids` the caller may see under `permission`. */
export async function visiblePeople(
  s: ScopedSession,
  ids: readonly string[],
  permission: string,
): Promise<Set<string>> {
  if (ids.length === 0 || !hasPermission(s.actor, permission)) return new Set();
  const condition = await personCondition(s, permission);
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, inArray(people.id, [...new Set(ids)])));
  return new Set(rows.map((r) => r.id));
}

export async function requireSeePerson(
  s: ScopedSession,
  personId: string,
  permission: string,
): Promise<void> {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
  if (!(await canSeePerson(s, personId, permission))) throw new NotFoundError();
}

export interface Seat {
  employmentId: string;
  legalEntityId: string | null;
  departmentId: string | null;
}

/** The employment a person holds on a date and the legal entity and department of its seat. */
export async function seatOn(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<Seat | null> {
  const [job] = await s.tx
    .select({ id: employments.id, positionId: employments.positionId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.personId, personId),
        lte(employments.startDate, date),
        or(isNull(employments.endDate), gte(employments.endDate, date)),
      ),
    )
    .orderBy(desc(employments.startDate))
    .limit(1);
  if (!job) return null;
  const [version] = await s.tx
    .select({
      legalEntityId: positionVersions.legalEntityId,
      departmentId: positionVersions.departmentId,
    })
    .from(positionVersions)
    .where(
      and(
        eq(positionVersions.orgId, s.actor.orgId),
        eq(positionVersions.positionId, job.positionId),
        lte(positionVersions.effectiveFrom, date),
        or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, date)),
      ),
    )
    .orderBy(desc(positionVersions.effectiveFrom))
    .limit(1);
  return {
    employmentId: job.id,
    legalEntityId: version?.legalEntityId ?? null,
    departmentId: version?.departmentId ?? null,
  };
}

export interface PersonLine {
  personId: string;
  fullName: string;
  userId: string | null;
  employeeCode: string | null;
}

/** Names and employee codes of people, read as the system: the caller's right was checked. */
export async function personLines(
  s: ScopedSession,
  ids: readonly string[],
): Promise<Map<string, PersonLine>> {
  const out = new Map<string, PersonLine>();
  if (ids.length === 0) return out;
  const list = [...new Set(ids)];
  const rows = await s.tx
    .select({ id: people.id, fullName: people.fullName, userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, list)));
  const codes = await s.tx
    .select({ personId: employments.personId, code: employmentDetails.employeeCode })
    .from(employments)
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(and(eq(employments.orgId, s.actor.orgId), inArray(employments.personId, list)));
  const codeOf = new Map(codes.filter((c) => c.code).map((c) => [c.personId, c.code!]));
  for (const row of rows) {
    out.set(row.id, {
      personId: row.id,
      fullName: row.fullName,
      userId: row.userId,
      employeeCode: codeOf.get(row.id) ?? null,
    });
  }
  return out;
}
