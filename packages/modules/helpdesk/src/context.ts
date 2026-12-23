import { randomInt } from 'node:crypto';
import { and, eq, inArray } from '@solarhr/db/orm';
import { orgs, people, roleAssignments, roles, users } from '@solarhr/db';
import {
  AccessDeniedError,
  ScopedSession,
  businessDate,
  getFieldCipher,
  systemActor,
} from '@solarhr/core';
import { indexNodes, loadNodes, managerOfNode } from '@solarhr/module-org';
import { now as clockNow } from './clock';

/** The signed-in user's id (a system session has none and may not use the user-facing services). */
export function actingUser(s: ScopedSession): string {
  if (!s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

/** The organisation's date now (never the browser's, never UTC). */
export async function orgToday(s: ScopedSession, at?: Date): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at ?? clockNow());
}

/** The caller's transaction under the system actor (policy reads and notifications; never a matter). */
export const systemSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

/** Display names of logins, by user id. */
export async function userNames(
  s: ScopedSession,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (list.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, list)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** The logins that exist, are active staff and belong to this organisation. */
export async function activeStaff(
  s: ScopedSession,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        inArray(users.id, [...ids]),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
      ),
    );
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Role keys the login holds today. */
export async function roleKeysOf(s: ScopedSession, userId: string): Promise<string[]> {
  const today = await orgToday(s);
  const rows = await s.tx
    .select({
      key: roles.key,
      from: roleAssignments.effectiveFrom,
      to: roleAssignments.effectiveTo,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .where(and(eq(roleAssignments.orgId, s.actor.orgId), eq(roleAssignments.userId, userId)));
  return [
    ...new Set(
      rows.filter((r) => r.from <= today && (r.to === null || r.to >= today)).map((r) => r.key),
    ),
  ];
}

/** The login of the person's reporting manager today (live from the seats), or null. */
export async function managerUserOf(s: ScopedSession, userId: string): Promise<string | null> {
  const [person] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, userId)));
  if (!person) return null;
  const nodes = await loadNodes(s.tx, s.actor.orgId, await orgToday(s));
  const own = nodes.find((node) => node.holder?.personId === person.id);
  if (!own) return null;
  const manager = managerOfNode(indexNodes(nodes), own.positionId).manager;
  const managerPerson = manager?.holder?.personId;
  if (!managerPerson) return null;
  const [login] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, managerPerson)));
  return login?.userId ?? null;
}

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

/**
 * A reference made of letters only (random, never a running number: nobody can count the matters
 * from it, and the notification guard never mistakes it for an identifier).
 */
export function randomReference(prefix: string, groups = 2, size = 4): string {
  const part = () =>
    Array.from({ length: size }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  return [prefix, ...Array.from({ length: groups }, part)].join('-');
}
