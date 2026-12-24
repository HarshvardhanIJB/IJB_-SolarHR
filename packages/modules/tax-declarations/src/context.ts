import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { employmentDetails, employments, orgs, people } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ScopedSession,
  getFieldCipher,
  businessDate,
  hasPermission,
  systemActor,
  type Grant,
} from '@solarhr/core';
import { payrollRunToday } from '@solarhr/module-payroll-run';
import { personCondition } from '@solarhr/module-people';
import { ENGINE_FLAG } from './constants';

/** The organisation's date (never the browser's, never UTC); the payroll clock, so tests can set it. */
export const today = (s: ScopedSession): Promise<string> => payrollRunToday(s);

/** Turns a stored instant into the organisation's calendar date (never the UTC one). */
export async function orgDates(s: ScopedSession): Promise<(instant: Date) => string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return (instant) => businessDate(org?.timezone ?? 'Asia/Kolkata', instant);
}

export function requirePermission(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

/** The system session on the caller's transaction, for derived writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

/** The caller's own session plus only the grants one checked read needs (audit names the person). */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  const grant = (permission: string): Grant => ({
    permission,
    scopeType: 'all',
    scopeRef: null,
    departmentIds: [],
    roleKey: 'tax-declarations',
  });
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
}

const depth = new WeakMap<object, number>();

/**
 * Lets the database show declaration rows to the pay engine or an approval, which act for someone
 * who may not read them directly, for this one piece of work. Callers have been checked first.
 */
export async function asEngine<T>(s: ScopedSession, work: () => Promise<T>): Promise<T> {
  const level = depth.get(s.tx) ?? 0;
  if (level === 0) await s.tx.execute(sql`select set_config(${ENGINE_FLAG}, 'on', true)`);
  depth.set(s.tx, level + 1);
  try {
    return await work();
  } finally {
    depth.set(s.tx, level);
    if (level === 0) {
      try {
        await s.tx.execute(sql`select set_config(${ENGINE_FLAG}, '', true)`);
      } catch {
        // The transaction has already failed and will roll back, the setting with it.
      }
    }
  }
}

export interface OwnPerson {
  personId: string;
  fullName: string;
  userId: string;
}

/** The person linked to the signed-in login. */
export async function ownPerson(s: ScopedSession): Promise<OwnPerson> {
  requirePermission(s, 'tax.declaration.own');
  if (!s.actor.userId) throw new NotFoundError('errors.tax.noPerson');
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
  if (!row) throw new NotFoundError('errors.tax.noPerson');
  return { personId: row.id, fullName: row.fullName, userId: s.actor.userId };
}

/**
 * Another person a payroll verifier may read: in the scope of their permission and never themselves
 * (their own declaration is read through their own screen, and nobody verifies their own).
 */
export async function requireOther(
  s: ScopedSession,
  personId: string,
  permission: 'tax.declaration.verify' | 'tax.regime.reopen',
): Promise<PersonLine> {
  requirePermission(s, permission);
  const condition = await personCondition(s, permission);
  const [seen] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, eq(people.id, personId)));
  if (!seen) throw new NotFoundError();
  const line = (await personLines(s, [personId])).get(personId);
  if (!line) throw new NotFoundError();
  if (line.userId !== null && line.userId === s.actor.userId)
    throw new AccessDeniedError('errors.tax.ownDeclaration');
  return line;
}

export interface PersonLine {
  personId: string;
  fullName: string;
  userId: string | null;
  employeeCode: string | null;
}

/** Names and employee codes of people; the caller's right to them was checked. */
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
  for (const row of rows)
    out.set(row.id, {
      personId: row.id,
      fullName: row.fullName,
      userId: row.userId,
      employeeCode: codeOf.get(row.id) ?? null,
    });
  return out;
}
