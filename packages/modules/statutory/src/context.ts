import { and, eq, inArray } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  getFieldCipher,
  hasPermission,
  ScopedSession,
  type Grant,
} from '@solarhr/core';
import { orgTimeZone } from '@solarhr/module-attendance';
import { fromJson, toJson } from '@solarhr/payroll';
import type { DocumentDeps } from '@solarhr/core/documents';
import type { PdfRenderer } from '@solarhr/core/templates';

/** What the jobs and tests pass to the generating functions: the object store, a clock and the PDF renderer. */
export interface FileDeps extends DocumentDeps {
  renderer?: PdfRenderer;
}

export const can = (s: ScopedSession, permission: string): boolean =>
  hasPermission(s.actor, permission);

export function require_(s: ScopedSession, permission: string): void {
  if (!can(s, permission)) throw new AccessDeniedError();
}

const grant = (permission: string): Grant => ({
  permission,
  scopeType: 'all',
  scopeRef: null,
  departmentIds: [],
  roleKey: 'statutory',
});

/**
 * The caller's own session plus only the grants one read needs (the user id stays the actor's, so
 * audit rows name the person). The caller has already been checked against this module's own
 * permission and scope; this is how the module's restricted files and lists the caller has no
 * direct right to are read. Never use it for a list that must be limited to the caller's scope.
 */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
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

/** Paise as text, the form amounts travel in. */
export const T = (n: bigint): string => n.toString();

/**
 * The organisation's calendar date of an instant (never the UTC date of its text): resolved with the
 * organisation's time zone, read once.
 */
export async function orgDays(s: ScopedSession): Promise<(at: Date | null) => string | null> {
  const timeZone = await orgTimeZone(s);
  return (at) => (at ? businessDate(timeZone, at) : null);
}
