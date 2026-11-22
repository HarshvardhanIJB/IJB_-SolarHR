import { and, eq, inArray } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ScopedSession,
  getFieldCipher,
  hasPermission,
  systemActor,
  type Grant,
} from '@solarhr/core';
import { orgToday } from '@solarhr/module-leave';
import { now as clockNow } from './clock';
import { SEAL } from './constants';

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
  roleKey: 'payroll-run',
});

/**
 * The caller's own session plus only the grants the work needs, the way the other modules are read:
 * the user id stays the actor's, so audit rows name the person. The caller has already been checked
 * against this module's own permission and scope.
 */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
}

/** The organisation's date now (never the browser's, never UTC). */
export async function today(s: ScopedSession, at?: Date): Promise<string> {
  return orgToday(s, at ?? clockNow());
}

export async function namesOf(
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

/** Names of logins (users) by id, for "prepared by" lines. A login with a person shows the person's name. */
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
  const { users } = await import('@solarhr/db');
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

export async function seal(s: ScopedSession, purpose: string, text: string): Promise<string> {
  return getFieldCipher().encrypt(text, { orgId: s.actor.orgId, purpose });
}

export async function unseal(s: ScopedSession, purpose: string, envelope: string): Promise<string> {
  return getFieldCipher().decrypt(envelope, { orgId: s.actor.orgId, purpose });
}

export { SEAL, NotFoundError };
