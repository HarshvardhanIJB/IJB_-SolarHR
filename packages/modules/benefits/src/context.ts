import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  employmentDetails,
  employments,
  orgs,
  people,
  personDetails,
  positionVersions,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ScopedSession,
  ValidationError,
  businessDate,
  getFieldCipher,
  hasPermission,
  systemActor,
  type Grant,
} from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import type { z } from 'zod';
import { now as clockNow } from './clock';
import { benefitPermissions as p } from './permissions';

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
    roleKey: 'benefits',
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

/** The person linked to the signed-in login, or null. */
export async function findOwnPerson(s: ScopedSession): Promise<string | null> {
  if (!s.actor.userId) return null;
  const [row] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  return row?.id ?? null;
}

export async function ownPersonId(s: ScopedSession): Promise<string> {
  const id = await findOwnPerson(s);
  if (!id) throw new NotFoundError('errors.benefits.noPerson');
  return id;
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

/**
 * The person an action is about: the caller themself (`benefits.self.manage`), or someone the caller may act
 * on under `permission`. Anyone else is "not found" for a holder of the permission and refused
 * otherwise.
 */
export async function subjectPerson(
  s: ScopedSession,
  personId: string | undefined,
  permission: string,
): Promise<string> {
  const mine = await findOwnPerson(s);
  if (!personId || personId === mine) {
    requirePermission(s, p['benefits.self.manage']);
    if (!mine) throw new NotFoundError('errors.benefits.noPerson');
    return mine;
  }
  requirePermission(s, permission);
  if (!(await visiblePeople(s, [personId], permission)).has(personId)) throw new NotFoundError();
  return personId;
}

export interface PersonFacts {
  personId: string;
  fullName: string;
  userId: string | null;
  employmentId: string;
  joinedOn: string;
  endsOn: string | null;
  gradeId: string | null;
  legalEntityId: string | null;
  departmentId: string | null;
  employmentType: string;
  employeeCode: string | null;
  dateOfBirth: string | null;
}

/**
 * What eligibility and the price are worked out from: the person's current (or coming) employment,
 * the grade, entity and department of its seat, and the date of birth on record.
 */
export async function personFacts(
  s: ScopedSession,
  personId: string,
  asOf: string,
): Promise<PersonFacts | null> {
  const [job] = await s.tx
    .select({
      id: employments.id,
      positionId: employments.positionId,
      startDate: employments.startDate,
      endDate: employments.endDate,
      fullName: people.fullName,
      userId: people.userId,
      type: employmentDetails.employmentType,
      code: employmentDetails.employeeCode,
      joinedOn: employmentDetails.dateOfJoining,
    })
    .from(employments)
    .innerJoin(people, eq(people.id, employments.personId))
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.personId, personId),
        or(isNull(employments.endDate), gte(employments.endDate, asOf)),
      ),
    )
    .orderBy(desc(employments.startDate))
    .limit(1);
  if (!job) return null;
  const seatDate = job.startDate > asOf ? job.startDate : asOf;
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
        lte(positionVersions.effectiveFrom, seatDate),
        or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, seatDate)),
      ),
    )
    .orderBy(desc(positionVersions.effectiveFrom))
    .limit(1);
  const [details] = await s.tx
    .select({ dateOfBirth: personDetails.dateOfBirth })
    .from(personDetails)
    .where(and(eq(personDetails.orgId, s.actor.orgId), eq(personDetails.personId, personId)));
  return {
    personId,
    fullName: job.fullName,
    userId: job.userId,
    employmentId: job.id,
    joinedOn: job.joinedOn ?? job.startDate,
    endsOn: job.endDate,
    gradeId: version?.gradeId ?? null,
    legalEntityId: version?.legalEntityId ?? null,
    departmentId: version?.departmentId ?? null,
    employmentType: job.type ?? 'permanent',
    employeeCode: job.code,
    dateOfBirth: details?.dateOfBirth ?? null,
  };
}

export interface PersonName {
  personId: string;
  fullName: string;
  employeeCode: string | null;
}

export async function personNames(
  s: ScopedSession,
  ids: readonly string[],
): Promise<Map<string, PersonName>> {
  const out = new Map<string, PersonName>();
  const list = [...new Set(ids)];
  if (list.length === 0) return out;
  const rows = await s.tx
    .select({ id: people.id, fullName: people.fullName, code: employmentDetails.employeeCode })
    .from(people)
    .leftJoin(employments, eq(employments.personId, people.id))
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, list)))
    .orderBy(sql`${employments.startDate} asc nulls first`);
  for (const row of rows)
    out.set(row.id, {
      personId: row.id,
      fullName: row.fullName,
      employeeCode: row.code ?? out.get(row.id)?.employeeCode ?? null,
    });
  return out;
}

export interface EmploymentChain {
  /** The employment and those that continue it (an internal transfer). */
  ids: Set<string>;
  /** The last working day of the chain, or null while it goes on. */
  endsOn: string | null;
  /** The employment the chain ends in: the same for every employment a transfer led there from. */
  lastId: string;
}

/**
 * How each employment of these people ends. A transfer ends one employment and continues in another,
 * so cover goes on; an exit ends it for good, and a later rehire is a new employment of its own.
 */
export async function employmentChains(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, EmploymentChain>> {
  const out = new Map<string, EmploymentChain>();
  const list = [...new Set(personIds)];
  if (list.length === 0) return out;
  const rows = await s.tx
    .select({
      id: employments.id,
      endDate: employments.endDate,
      next: employments.continuedByEmploymentId,
    })
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), inArray(employments.personId, list)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const row of rows) {
    const ids = new Set([row.id]);
    let last = row;
    while (last.next && byId.has(last.next) && !ids.has(last.next)) {
      last = byId.get(last.next)!;
      ids.add(last.id);
    }
    out.set(row.id, { ids, endsOn: last.endDate, lastId: last.id });
  }
  return out;
}

/** Parses with a zod schema and refuses with the module's own translated words. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues[0]?.message ?? '';
  throw new ValidationError(message.startsWith('errors.') ? message : 'errors.benefits.invalid');
}
