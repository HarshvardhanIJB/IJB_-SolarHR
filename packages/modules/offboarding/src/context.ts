import { and, eq } from '@solarhr/db/orm';
import { exitCases, orgs, people, type Executor } from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  defineResource,
  getFieldCipher,
  hasPermission,
  ScopedSession,
  systemActor,
  type Grant,
} from '@solarhr/core';
import { now } from './clock';
import { offboardingPermissions as p } from './permissions';

export const casesResource = defineResource({
  type: 'offboarding.exit_case',
  table: exitCases,
  permissions: {
    read: p['offboarding.case.read'],
    create: p['offboarding.case.raise'],
    update: p['offboarding.case.raise'],
    delete: p['offboarding.case.raise'],
  },
  scope: {
    entity: exitCases.legalEntityId,
    department: exitCases.departmentId,
    subject: exitCases.personId,
  },
});

export const can = (s: ScopedSession, permission: string): boolean =>
  hasPermission(s.actor, permission);

export function require_(s: ScopedSession, permission: string): void {
  if (!can(s, permission)) throw new AccessDeniedError();
}

export function requireUser(s: ScopedSession): string {
  if (s.actor.userType !== 'staff' || !s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

/** The system session on the caller's transaction, for derived writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());

const grant = (permission: string): Grant => ({
  permission,
  scopeType: 'all',
  scopeRef: null,
  departmentIds: [],
  roleKey: 'offboarding',
});

/**
 * The caller's own session plus only the grants one call into another module needs (ending the
 * employment, opening the settlement). The user id stays the caller's, so audit rows name them.
 * The caller was already checked against this module's own permission for the person concerned.
 */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
}

/** The organisation's date now (never the browser's, never UTC). */
export async function orgToday(ex: Executor, orgId: string, at: Date = now()) {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at);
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

export async function sealJson(s: ScopedSession, purpose: string, value: unknown): Promise<string> {
  return getFieldCipher().encrypt(JSON.stringify(value), { orgId: s.actor.orgId, purpose });
}

export async function unsealJson<T>(
  s: ScopedSession,
  purpose: string,
  envelope: string,
): Promise<T> {
  return JSON.parse(
    await getFieldCipher().decrypt(envelope, { orgId: s.actor.orgId, purpose }),
  ) as T;
}

export const INTERVIEW_SEAL = 'offboarding.interview';
