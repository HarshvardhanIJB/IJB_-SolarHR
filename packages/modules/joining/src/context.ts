import { and, eq, inArray, sql } from '@solarhr/db/orm';
import {
  joinings,
  joiningAcknowledgements,
  joiningEvents,
  orgs,
  probationPeriods,
  probationReviews,
  roleAssignments,
  roles,
  users,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  defineResource,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  ScopedSession,
  systemActor,
  type Actor,
  type Grant,
} from '@solarhr/core';
import { AUDIT, joiningPermissions as p } from './permissions';

/*
 * Loaders and the ways into a joining. HR reaches a joining through the record resource, whose scope
 * is the seat's department and legal entity; a task owner, a buddy or the joiner reaches only what
 * they own, checked by the services. Data of other modules is then read and written under a session
 * that carries only the grants the work needs (see `delegated`), the way onboarding runs its services.
 */

const rw = (read: string, write: string) => ({
  read,
  create: write,
  update: write,
  delete: write,
});

export const joiningsResource = defineResource({
  type: AUDIT.record,
  table: joinings,
  permissions: rw(p['joining.record.read'], p['joining.record.manage']),
  scope: { entity: joinings.legalEntityId, department: joinings.departmentId },
});

/** Probation periods and reviews are scoped by the person too, so a manager reaches their own line (team scope). */
export const probationPeriodsResource = defineResource({
  type: AUDIT.probation,
  table: probationPeriods,
  permissions: rw(p['joining.probation.read'], p['joining.probation.review']),
  scope: {
    entity: probationPeriods.legalEntityId,
    department: probationPeriods.departmentId,
    subject: probationPeriods.personId,
  },
});

export const probationReviewsResource = defineResource({
  type: AUDIT.probation,
  table: probationReviews,
  permissions: rw(p['joining.probation.read'], p['joining.probation.review']),
  scope: {
    entity: probationReviews.legalEntityId,
    department: probationReviews.departmentId,
    subject: probationReviews.personId,
  },
});

/** Acknowledgements are scoped by where the person sits and by the person (a manager reaches their team). */
export const acknowledgementsResource = defineResource({
  type: AUDIT.acknowledgement,
  table: joiningAcknowledgements,
  permissions: rw(p['joining.policy.read'], p['joining.policy.manage']),
  scope: {
    entity: joiningAcknowledgements.legalEntityId,
    department: joiningAcknowledgements.departmentId,
    subject: joiningAcknowledgements.personId,
  },
});

export type JoiningRow = typeof joinings.$inferSelect;

/** A system session on the same transaction, for what a person's permissions do not cover. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());

const grant = (permission: string): Grant => ({
  permission,
  scopeType: 'all',
  scopeRef: null,
  departmentIds: [],
  roleKey: 'joining',
});

/**
 * The same person on the same transaction with extra grants for the checked work: the actor keeps
 * their user id, so audit trails and makers name the person, never the system. Call only after the
 * access to the joining (or the authority for the work) was verified.
 */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  const actor: Actor = { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] };
  return new ScopedSession(s.tx, actor, getFieldCipher());
}

export function requirePermission(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

export function requireStaff(s: ScopedSession): string {
  if (s.actor.userType !== 'staff' || !s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

export function requireCandidate(actor: Actor): string {
  if (actor.userType !== 'candidate' || !actor.userId || !actor.active)
    throw new AccessDeniedError();
  return actor.userId;
}

/** The organisation's date in its own time zone: the only "today" the services use. */
export async function orgToday(
  ex: Executor,
  orgId: string,
  at: Date = new Date(),
): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at);
}
export const sessionToday = (s: ScopedSession) => orgToday(s.tx, s.actor.orgId);

export async function orgName(ex: Executor, orgId: string): Promise<string> {
  const [org] = await ex.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, orgId));
  return org?.name ?? 'The company';
}

/** A joining in the staff member's scope for `permission`. Out of scope is "not found". */
export async function staffJoining(
  s: ScopedSession,
  joiningId: string,
  permission: string,
  options: { lock?: boolean } = {},
): Promise<JoiningRow> {
  requireStaff(s);
  requirePermission(s, permission);
  const scope = await s.where(joiningsResource, permission);
  const query = s.tx
    .select()
    .from(joinings)
    .where(and(scope, eq(joinings.id, joiningId)));
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

export interface EventInput {
  joiningId: string;
  kind: string;
  reason?: string | null;
  detail?: Record<string, unknown> | null;
}

/** One line of a joining's history. Never carries a sensitive value or a person's own words. */
export async function addEvent(s: ScopedSession, input: EventInput): Promise<void> {
  await s.tx.insert(joiningEvents).values({
    orgId: s.actor.orgId,
    joiningId: input.joiningId,
    kind: input.kind,
    actorId: s.actor.userId,
    reason: input.reason ?? null,
    detail: input.detail ?? null,
  });
}

export const auditJoining = (
  s: ScopedSession,
  joiningId: string,
  action: string,
  metadata: Record<string, unknown> = {},
  before?: Record<string, unknown>,
  after?: Record<string, unknown>,
) =>
  s.audit({
    action,
    entityType: AUDIT.record,
    entityId: joiningId,
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    metadata,
  });

/** Staff logins that hold one of the roles today (for the owners of role-owned tasks). */
export async function usersWithRole(
  ex: Executor,
  orgId: string,
  roleKey: string,
  today: string,
): Promise<string[]> {
  const rows = await ex
    .selectDistinct({ id: users.id })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roles.key, roleKey),
        eq(users.userType, 'staff'),
        eq(users.status, 'active'),
        sql`${roleAssignments.effectiveFrom} <= ${today}`,
        sql`(${roleAssignments.effectiveTo} is null or ${roleAssignments.effectiveTo} >= ${today})`,
      ),
    );
  return rows.map((r) => r.id);
}

/** The role keys the user holds today. */
export async function roleKeysOf(
  ex: Executor,
  orgId: string,
  userId: string,
  today: string,
): Promise<string[]> {
  const rows = await ex
    .selectDistinct({ key: roles.key })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roleAssignments.userId, userId),
        sql`${roleAssignments.effectiveFrom} <= ${today}`,
        sql`(${roleAssignments.effectiveTo} is null or ${roleAssignments.effectiveTo} >= ${today})`,
      ),
    );
  return rows.map((r) => r.key);
}

/** Names of users by id (for showing who is doing or did something). */
export async function userNames(
  ex: Executor,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const rows = await ex
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export const auditSettings = (
  s: ScopedSession,
  action: string,
  metadata: Record<string, unknown> = {},
  before?: Record<string, unknown>,
  after?: Record<string, unknown>,
) =>
  s.audit({
    action,
    entityType: AUDIT.settings,
    entityId: s.actor.orgId,
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    metadata,
  });
