import { and, eq, inArray } from '@solarhr/db/orm';
import { people, users } from '@solarhr/db';
import {
  AccessDeniedError,
  ScopedSession,
  businessDate,
  getFieldCipher,
  hasPermission,
  systemActor,
  type Grant,
} from '@solarhr/core';
import { orgTimeZone } from '@solarhr/module-attendance';
import { toJson, fromJson } from '@solarhr/payroll';
import { now as clockNow } from './clock';

export const can = (s: ScopedSession, permission: string): boolean =>
  hasPermission(s.actor, permission);

export function require_(s: ScopedSession, permission: string): void {
  if (!can(s, permission)) throw new AccessDeniedError();
}

/** The system session on the caller's transaction, for derived writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

const grant = (permission: string): Grant => ({
  permission,
  scopeType: 'all',
  scopeRef: null,
  departmentIds: [],
  roleKey: 'settlements',
});

/**
 * The caller's own session plus only the grants one read of another module needs. The user id stays
 * the actor's, so audit rows name the person. The caller was already checked against this module's
 * permission and scope for the person concerned.
 */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
}

/** The organisation's date now (never the browser's, never UTC). */
export async function orgToday(s: ScopedSession, at?: Date): Promise<string> {
  return businessDate(await orgTimeZone(s), at ?? clockNow());
}

export async function sealJson(s: ScopedSession, purpose: string, value: unknown): Promise<string> {
  return getFieldCipher().encrypt(toJson(value), { orgId: s.actor.orgId, purpose });
}

export async function unsealJson<T>(
  s: ScopedSession,
  purpose: string,
  envelope: string,
): Promise<T> {
  return fromJson<T>(await getFieldCipher().decrypt(envelope, { orgId: s.actor.orgId, purpose }));
}

/** A keyed hash (reveals nothing about the amounts in it). */
export function keyedHash(orgId: string, value: unknown): string {
  return getFieldCipher().blindIndex(toJson(value), { orgId, kind: 'salary' });
}

export async function personNames(
  s: ScopedSession,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, [...new Set(ids)])));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Names of logins by id; a login with a person shows the person's name. */
export async function userNames(
  s: ScopedSession,
  userIds: readonly (string | null)[],
): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const rows = await s.tx
    .select({ userId: people.userId, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.userId, ids)));
  for (const r of rows) if (r.userId) out.set(r.userId, r.name);
  const missing = ids.filter((i) => !out.has(i));
  if (missing.length > 0) {
    const u = await s.tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, missing)));
    for (const r of u) out.set(r.id, r.name);
  }
  return out;
}

export async function sealText(s: ScopedSession, purpose: string, value: string): Promise<string> {
  return getFieldCipher().encrypt(value, { orgId: s.actor.orgId, purpose });
}

export async function unsealText(
  s: ScopedSession,
  purpose: string,
  envelope: string,
): Promise<string> {
  return getFieldCipher().decrypt(envelope, { orgId: s.actor.orgId, purpose });
}
