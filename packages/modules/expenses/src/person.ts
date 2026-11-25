import { and, desc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import {
  departments,
  employmentDetails,
  employments,
  grades,
  people,
  positionVersions,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ScopedSession,
  businessDate,
  getFieldCipher,
  hasPermission,
  systemActor,
} from '@solarhr/core';
import { orgTimeZone } from '@solarhr/module-attendance';
import { personCondition } from '@solarhr/module-people';
import { now as clockNow } from './clock';

/** The system session on the caller's transaction, for derived writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

/** The person linked to the signed-in login. */
export async function ownPerson(
  s: ScopedSession,
): Promise<{ personId: string; fullName: string; userId: string }> {
  if (!s.actor.userId) throw new NotFoundError('errors.expenses.noPerson');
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
  if (!row) throw new NotFoundError('errors.expenses.noPerson');
  return { personId: row.id, fullName: row.fullName, userId: s.actor.userId };
}

/** The organisation's date now (never the browser's, never UTC). */
export async function orgToday(s: ScopedSession, at?: Date): Promise<string> {
  return businessDate(await orgTimeZone(s), at ?? clockNow());
}

/** True when the person (of `id`) is within what the caller may see under `permission`. */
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

export async function requireSeePerson(
  s: ScopedSession,
  personId: string,
  permission: string,
): Promise<void> {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
  if (!(await canSeePerson(s, personId, permission))) throw new NotFoundError();
}

export interface Seat {
  gradeCode: string | null;
  legalEntityId: string | null;
  departmentId: string | null;
}

/** Grade, legal entity and department of a person's seat on a date (reads one after the other on the shared connection). */
export async function seatOn(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<Seat | null> {
  const [job] = await s.tx
    .select({ positionId: employments.positionId })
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
      gradeId: positionVersions.gradeId,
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
  if (!version) return null;
  const [grade] = await s.tx
    .select({ code: grades.code })
    .from(grades)
    .where(and(eq(grades.orgId, s.actor.orgId), eq(grades.id, version.gradeId)));
  return {
    gradeCode: grade?.code ?? null,
    legalEntityId: version.legalEntityId,
    departmentId: version.departmentId,
  };
}

export interface PersonLine {
  personId: string;
  fullName: string;
  userId: string | null;
  employeeCode: string | null;
}

/** Names (and employee codes) of people, as the system: the caller's right to the claim was checked. */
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

export async function departmentNames(
  s: ScopedSession,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  if (list.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(and(eq(departments.orgId, s.actor.orgId), inArray(departments.id, list)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * The caller's own session plus only the grants one call needs (the user id stays the actor's, so
 * audit rows name the person). The caller was already checked against this module's permissions and
 * scope; this is how the module reaches the document store for a bill the caller may handle.
 */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  return new ScopedSession(
    s.tx,
    {
      ...s.actor,
      grants: [
        ...s.actor.grants,
        ...permissions.map((permission) => ({
          permission,
          scopeType: 'all' as const,
          scopeRef: null,
          departmentIds: [],
          roleKey: 'expenses',
        })),
      ],
    },
    getFieldCipher(),
  );
}
