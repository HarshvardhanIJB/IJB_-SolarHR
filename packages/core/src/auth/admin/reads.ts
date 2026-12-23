import { alias } from '@solarhr/db/pg-core';
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from '@solarhr/db/orm';
import {
  accessChanges,
  auditLog,
  departments,
  legalEntities,
  loginInvitations,
  people,
  rolePermissions,
  roleAssignments,
  roles,
  sessions,
  users,
} from '@solarhr/db';
import { grantsFor } from '../../access/actor';
import { listPermissions } from '../../access/permissions';
import type { ScopedSession } from '../../access/scope';
import { getVisibleRequest } from '../../approvals/engine';
import { AccessDeniedError, NotFoundError } from '../../errors';
import { firstAppointmentState } from './changes';
import { loginSecrets, type LoginStateValue } from './logins';
import {
  actorUserId,
  DIRECTOR_ROLE_KEY,
  eligibleApprovers,
  isGuarded,
  isSensitivePattern,
  orgToday,
  requireOrgWide,
  withOwnerRights,
} from './shared';

/*
 * What the Access screens read. The lists and a person's access need `core.user.manage` or
 * `core.role.manage` org-wide; the roles table needs `core.role.read`; one's own access needs nothing.
 * Phone numbers are shown by their last four digits only; session tokens and secrets never leave.
 */

export interface RoleHeld {
  assignmentId: string;
  roleKey: string;
  roleName: string;
  scopeType: string;
  scopeLabel: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  sensitive: boolean;
}

export interface AccessListRow {
  userId: string;
  name: string;
  email: string;
  personId: string | null;
  state: LoginStateValue;
  twoFactor: boolean;
  lastSignInAt: Date | null;
  roles: { roleKey: string; roleName: string; scopeLabel: string | null }[];
  pending: number;
  guarded: boolean;
}

const lastSignIn = sql<Date | null>`(select max(a.occurred_at) from audit_log a
  where a.org_id = users.org_id and a.action = 'auth.sign_in'
    and a.entity_type = 'core.user' and a.entity_id = users.id::text)`;

function readAccess(s: ScopedSession) {
  requireOrgWide(s.actor, 'core.user.manage', 'core.role.manage');
}

/** Sensitive roles: by their permissions, and the director role (its holders approve access changes). */
async function sensitiveRoleIds(s: ScopedSession): Promise<Set<string>> {
  const rows = await s.tx
    .select({ roleId: rolePermissions.roleId, permission: rolePermissions.permission })
    .from(rolePermissions)
    .where(eq(rolePermissions.orgId, s.actor.orgId));
  const directors = await s.tx
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, DIRECTOR_ROLE_KEY)));
  return new Set([
    ...rows.filter((row) => isSensitivePattern(row.permission)).map((r) => r.roleId),
    ...directors.map((r) => r.id),
  ]);
}

async function rolesHeld(
  s: ScopedSession,
  userIds: readonly string[],
): Promise<Map<string, RoleHeld[]>> {
  const result = new Map<string, RoleHeld[]>();
  if (userIds.length === 0) return result;
  const today = await orgToday(s.tx, s.actor.orgId);
  const sensitive = await sensitiveRoleIds(s);
  const rows = await s.tx
    .select({
      assignmentId: roleAssignments.id,
      userId: roleAssignments.userId,
      roleId: roles.id,
      roleKey: roles.key,
      roleName: roles.name,
      scopeType: roleAssignments.scopeType,
      entityCode: legalEntities.code,
      departmentName: departments.name,
      effectiveFrom: roleAssignments.effectiveFrom,
      effectiveTo: roleAssignments.effectiveTo,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .leftJoin(legalEntities, eq(legalEntities.id, roleAssignments.scopeRef))
    .leftJoin(departments, eq(departments.id, roleAssignments.scopeRef))
    .where(
      and(
        eq(roleAssignments.orgId, s.actor.orgId),
        inArray(roleAssignments.userId, [...userIds]),
        or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
      ),
    )
    .orderBy(asc(roles.name));
  for (const row of rows) {
    const list = result.get(row.userId) ?? [];
    list.push({
      assignmentId: row.assignmentId,
      roleKey: row.roleKey,
      roleName: row.roleName,
      scopeType: row.scopeType,
      scopeLabel:
        row.scopeType === 'entity'
          ? row.entityCode
          : row.scopeType === 'department'
            ? row.departmentName
            : null,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
      sensitive: sensitive.has(row.roleId),
    });
    result.set(row.userId, list);
  }
  return result;
}

function stateOf(
  status: 'active' | 'disabled',
  secret: { hasPassword: boolean; invitationExpiresAt: Date | null } | undefined,
): LoginStateValue {
  if (status === 'disabled') return 'disabled';
  if (secret?.hasPassword) return 'active';
  return secret?.invitationExpiresAt ? 'invited' : 'notInvited';
}

/** Everyone with a staff login: roles, state, second factor, last sign-in, pending changes. */
export async function listAccess(s: ScopedSession): Promise<AccessListRow[]> {
  readAccess(s);
  const rows = await s.tx
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      status: users.status,
      twoFactor: users.twoFactorEnabled,
      personId: people.id,
      lastSignInAt: lastSignIn,
      pending: sql<number>`(select count(*)::int from access_changes c
        where c.org_id = users.org_id and c.target_user_id = users.id and c.status = 'pending')`,
      guarded: sql<boolean>`access_user_is_guarded(users.org_id, users.id)`,
    })
    .from(users)
    .leftJoin(people, and(eq(people.userId, users.id), eq(people.orgId, users.orgId)))
    .where(and(eq(users.orgId, s.actor.orgId), eq(users.userType, 'staff')))
    .orderBy(asc(users.name));
  const ids = rows.map((row) => row.userId);
  const [held, secrets] = [await rolesHeld(s, ids), await loginSecrets(s.tx, ids)];
  return rows.map((row) => ({
    userId: row.userId,
    name: row.name,
    email: row.email,
    personId: row.personId,
    state: stateOf(row.status, secrets.get(row.userId)),
    twoFactor: row.twoFactor,
    lastSignInAt: row.lastSignInAt ? new Date(row.lastSignInAt) : null,
    roles: (held.get(row.userId) ?? []).map((role) => ({
      roleKey: role.roleKey,
      roleName: role.roleName,
      scopeLabel: role.scopeLabel,
    })),
    pending: Number(row.pending),
    guarded: row.guarded === true,
  }));
}

/** Current people without a login, for "Create logins" (with whether a login can be made). */
export async function listPeopleWithoutLogin(s: ScopedSession) {
  requireOrgWide(s.actor, 'core.user.manage');
  const today = await orgToday(s.tx, s.actor.orgId);
  const rows = await s.tx
    .select({
      personId: people.id,
      fullName: people.fullName,
      workEmail: people.workEmail,
      current: sql<boolean>`exists (
        select 1 from employments e
         where e.org_id = people.org_id and e.person_id = people.id
           and (e.end_date is null or e.end_date >= ${today}::date))`,
    })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), isNull(people.userId), eq(people.active, true)))
    .orderBy(asc(people.fullName));
  return rows
    .filter((row) => row.current)
    .map((row) => ({
      personId: row.personId,
      fullName: row.fullName,
      workEmail: row.workEmail,
      canCreate: Boolean(row.workEmail && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(row.workEmail.trim())),
    }));
}

const maskPhone = (phone: string | null) => (phone ? `•••• ${phone.slice(-4)}` : null);

export interface HistoryEntry {
  id: string;
  kind: string;
  status: string;
  roleName: string | null;
  scopeLabel: string | null;
  proposedBy: string | null;
  decidedBy: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  appliedAt: Date | null;
  needsSecondUser: boolean;
  approvalRequestId: string | null;
  /** The recovery's link is waiting for the viewer, who approved it, to be shown once. */
  linkWaiting: boolean;
  /** The person this entry is about, when it is not the login whose history this is (the appointee). */
  about: string | null;
  /** The first appointment: made by one person alone (the screen says so in words). */
  alone: boolean;
}

/** Changes to this login, and the first appointment if this login made it (it is theirs too). */
function aboutOrAppointedBy(orgId: string, userId: string) {
  return and(
    eq(accessChanges.orgId, orgId),
    or(
      eq(accessChanges.targetUserId, userId),
      and(eq(accessChanges.kind, 'first_appointment'), eq(accessChanges.proposedBy, userId)),
    ),
  );
}

async function historyOf(s: ScopedSession, userId: string): Promise<HistoryEntry[]> {
  const proposer = alias(users, 'proposer');
  const decider = alias(users, 'decider');
  const target = alias(users, 'target');
  const rows = await s.tx
    .select({
      id: accessChanges.id,
      kind: accessChanges.kind,
      status: accessChanges.status,
      roleName: roles.name,
      scopeType: accessChanges.scopeType,
      entityCode: legalEntities.code,
      departmentName: departments.name,
      proposedBy: proposer.name,
      decidedById: accessChanges.decidedBy,
      decidedBy: decider.name,
      createdAt: accessChanges.createdAt,
      decidedAt: accessChanges.decidedAt,
      appliedAt: accessChanges.appliedAt,
      needsSecondUser: accessChanges.needsSecondUser,
      approvalRequestId: accessChanges.approvalRequestId,
      targetUserId: accessChanges.targetUserId,
      targetName: target.name,
    })
    .from(accessChanges)
    .innerJoin(target, eq(target.id, accessChanges.targetUserId))
    .leftJoin(roles, eq(roles.id, accessChanges.roleId))
    .leftJoin(legalEntities, eq(legalEntities.id, accessChanges.scopeRef))
    .leftJoin(departments, eq(departments.id, accessChanges.scopeRef))
    .leftJoin(proposer, eq(proposer.id, accessChanges.proposedBy))
    .leftJoin(decider, eq(decider.id, accessChanges.decidedBy))
    .where(aboutOrAppointedBy(s.actor.orgId, userId))
    .orderBy(desc(accessChanges.createdAt));
  const recoveries = rows.filter((row) => row.kind === 'recover' && row.status === 'applied');
  const shown = new Set<string>();
  if (recoveries.length > 0) {
    await withOwnerRights(s.tx, async () => {
      const links = await s.tx
        .select({ changeId: loginInvitations.accessChangeId })
        .from(loginInvitations)
        .where(
          inArray(
            loginInvitations.accessChangeId,
            recoveries.map((row) => row.id),
          ),
        );
      for (const link of links) if (link.changeId) shown.add(link.changeId);
    });
  }
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    roleName: row.roleName,
    scopeLabel:
      row.scopeType === 'entity'
        ? row.entityCode
        : row.scopeType === 'department'
          ? row.departmentName
          : null,
    proposedBy: row.proposedBy,
    decidedBy: row.decidedBy,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
    appliedAt: row.appliedAt,
    needsSecondUser: row.needsSecondUser,
    approvalRequestId: row.approvalRequestId,
    about: row.targetUserId === userId ? null : row.targetName,
    alone: row.kind === 'first_appointment',
    linkWaiting:
      row.kind === 'recover' &&
      row.status === 'applied' &&
      row.decidedById === s.actor.userId &&
      !shown.has(row.id),
  }));
}

/** Who created the login and when it was first used (the person's own page shows this too). */
async function originOf(s: ScopedSession, userId: string) {
  const [created] = await s.tx
    .select({ by: users.name, at: accessChanges.createdAt })
    .from(accessChanges)
    .leftJoin(users, eq(users.id, accessChanges.proposedBy))
    .where(
      and(
        eq(accessChanges.orgId, s.actor.orgId),
        eq(accessChanges.targetUserId, userId),
        eq(accessChanges.kind, 'login_created'),
      ),
    )
    .limit(1);
  let createdBy = created?.by ?? null;
  let createdAt = created?.at ?? null;
  if (!created) {
    // Logins made elsewhere (setup, a joining): the audit entry that created them.
    const [entry] = await s.tx
      .select({ by: users.name, at: auditLog.occurredAt })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.actorUserId))
      .where(
        and(
          eq(auditLog.orgId, s.actor.orgId),
          eq(auditLog.entityType, 'core.user'),
          eq(auditLog.entityId, userId),
          eq(auditLog.action, 'create'),
        ),
      )
      .orderBy(asc(auditLog.occurredAt))
      .limit(1);
    createdBy = entry?.by ?? null;
    createdAt = entry?.at ?? null;
  }
  const firstUsedAt = await withOwnerRights(s.tx, async () => {
    const [row] = await s.tx
      .select({ at: sql<Date | null>`min(${loginInvitations.usedAt})` })
      .from(loginInvitations)
      .where(eq(loginInvitations.userId, userId));
    return row?.at ? new Date(row.at) : null;
  });
  return { createdBy, createdAt, firstUsedAt };
}

/** One person's access: roles with scope, pending changes, sessions, history. */
export async function accessRecord(s: ScopedSession, userId: string) {
  readAccess(s);
  const [user] = await s.tx
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      phone: users.phoneNumber,
      phoneVerified: users.phoneNumberVerified,
      status: users.status,
      userType: users.userType,
      twoFactor: users.twoFactorEnabled,
      personId: people.id,
      lastSignInAt: lastSignIn,
    })
    .from(users)
    .leftJoin(people, and(eq(people.userId, users.id), eq(people.orgId, users.orgId)))
    .where(and(eq(users.id, userId), eq(users.orgId, s.actor.orgId)));
  if (!user || user.userType !== 'staff') throw new NotFoundError('errors.access.notFound');
  const [held, secrets, history, origin] = [
    await rolesHeld(s, [userId]),
    await loginSecrets(s.tx, [userId]),
    await historyOf(s, userId),
    await originOf(s, userId),
  ];
  const sessionRows = await withOwnerRights(s.tx, () =>
    s.tx
      .select({
        id: sessions.id,
        createdAt: sessions.createdAt,
        expiresAt: sessions.expiresAt,
        ipAddress: sessions.ipAddress,
        userAgent: sessions.userAgent,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), sql`${sessions.expiresAt} > now()`))
      .orderBy(desc(sessions.createdAt)),
  );
  const today = await orgToday(s.tx, s.actor.orgId);
  const me = actorUserId(s.actor);
  const pending = history.filter((entry) => entry.status === 'pending');
  const approvers = await eligibleApprovers(s.tx, s.actor.orgId, today, [userId]);
  const secret = secrets.get(userId);
  const first = await firstAppointmentState(s);
  return {
    userId: user.userId,
    name: user.name,
    email: user.email,
    phone: maskPhone(user.phone),
    phoneVerified: user.phoneVerified,
    personId: user.personId,
    state: stateOf(user.status, secret),
    hasPassword: secret?.hasPassword ?? false,
    invitationExpiresAt: secret?.invitationExpiresAt ?? null,
    twoFactor: user.twoFactor,
    lastSignInAt: user.lastSignInAt ? new Date(user.lastSignInAt) : null,
    guarded: await isGuarded(s.tx, s.actor.orgId, userId),
    roles: held.get(userId) ?? [],
    pending,
    sessions: sessionRows,
    history,
    ...origin,
    own: me === userId,
    /** Someone other than the viewer and this person who could approve a change: false = refused. */
    secondUserAvailable: approvers.some((id) => id !== me),
    canManageUsers: grantsFor(s.actor, 'core.user.manage').some((g) => g.scopeType === 'all'),
    canManageRoles: grantsFor(s.actor, 'core.role.manage').some((g) => g.scopeType === 'all'),
    firstAppointment: {
      available: first.available && me !== userId,
      done: first.done,
    },
  };
}

/** Every role and what it may do, read-only. Needs `core.role.read`. */
export async function listRoles(s: ScopedSession) {
  if (grantsFor(s.actor, 'core.role.read').length === 0) throw new AccessDeniedError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const described = new Map(listPermissions().map((p) => [p.key, p.description]));
  const roleRows = await s.tx
    .select({
      id: roles.id,
      key: roles.key,
      name: roles.name,
      description: roles.description,
      holders: sql<number>`(select count(distinct ra.user_id)::int from role_assignments ra
        join users u on u.id = ra.user_id
        where ra.role_id = roles.id and u.status = 'active'
          and ra.effective_from <= ${today}::date
          and (ra.effective_to is null or ra.effective_to >= ${today}::date))`,
    })
    .from(roles)
    .where(eq(roles.orgId, s.actor.orgId))
    .orderBy(asc(roles.name));
  const grants = await s.tx
    .select({
      roleId: rolePermissions.roleId,
      permission: rolePermissions.permission,
      scopeLimit: rolePermissions.scopeLimit,
    })
    .from(rolePermissions)
    .where(eq(rolePermissions.orgId, s.actor.orgId))
    .orderBy(asc(rolePermissions.permission));
  return roleRows.map((role) => {
    const own = grants.filter((grant) => grant.roleId === role.id);
    return {
      key: role.key,
      name: role.name,
      description: role.description,
      holders: Number(role.holders),
      sensitive:
        role.key === DIRECTOR_ROLE_KEY || own.some((grant) => isSensitivePattern(grant.permission)),
      permissions: own.map((grant) => ({
        key: grant.permission,
        description: described.get(grant.permission) ?? null,
        scopeLimit: grant.scopeLimit,
        sensitive: isSensitivePattern(grant.permission),
      })),
    };
  });
}

/** One's own access: roles, who made the login and when it was first used, second factor. */
export async function myAccess(s: ScopedSession) {
  const me = actorUserId(s.actor);
  const [user] = await s.tx
    .select({
      name: users.name,
      email: users.email,
      twoFactor: users.twoFactorEnabled,
      phone: users.phoneNumber,
      phoneVerified: users.phoneNumberVerified,
    })
    .from(users)
    .where(and(eq(users.id, me), eq(users.orgId, s.actor.orgId)));
  if (!user) throw new NotFoundError('errors.access.notFound');
  const held = await rolesHeld(s, [me]);
  const origin = await originOf(s, me);
  const proposer = alias(users, 'proposer');
  const appointee = alias(users, 'appointee');
  const changes = await s.tx
    .select({
      id: accessChanges.id,
      kind: accessChanges.kind,
      status: accessChanges.status,
      roleName: roles.name,
      proposedBy: proposer.name,
      createdAt: accessChanges.createdAt,
      appliedAt: accessChanges.appliedAt,
      targetUserId: accessChanges.targetUserId,
      targetName: appointee.name,
    })
    .from(accessChanges)
    .innerJoin(appointee, eq(appointee.id, accessChanges.targetUserId))
    .leftJoin(roles, eq(roles.id, accessChanges.roleId))
    .leftJoin(proposer, eq(proposer.id, accessChanges.proposedBy))
    .where(aboutOrAppointedBy(s.actor.orgId, me))
    .orderBy(desc(accessChanges.createdAt))
    .limit(50);
  return {
    name: user.name,
    email: user.email,
    twoFactor: user.twoFactor,
    phone: maskPhone(user.phone),
    phoneVerified: user.phoneVerified,
    roles: held.get(me) ?? [],
    ...origin,
    changes: changes.map(({ targetUserId, targetName, ...change }) => ({
      ...change,
      about: targetUserId === me ? null : targetName,
      alone: change.kind === 'first_appointment',
    })),
  };
}

/**
 * One access change, for the screen where its second user decides it: readable by whoever may read
 * the approval request (its proposer and approvers) and by those who read access.
 */
export async function getAccessChange(s: ScopedSession, changeId: string) {
  const me = actorUserId(s.actor);
  const proposer = alias(users, 'proposer');
  const decider = alias(users, 'decider');
  const target = alias(users, 'target');
  const [row] = await s.tx
    .select({
      id: accessChanges.id,
      kind: accessChanges.kind,
      status: accessChanges.status,
      targetUserId: accessChanges.targetUserId,
      targetName: target.name,
      roleName: roles.name,
      scopeType: accessChanges.scopeType,
      entityCode: legalEntities.code,
      departmentName: departments.name,
      newValue: accessChanges.newValue,
      reason: accessChanges.reason,
      proposedById: accessChanges.proposedBy,
      proposedBy: proposer.name,
      decidedById: accessChanges.decidedBy,
      decidedBy: decider.name,
      createdAt: accessChanges.createdAt,
      decidedAt: accessChanges.decidedAt,
      appliedAt: accessChanges.appliedAt,
      needsSecondUser: accessChanges.needsSecondUser,
      approvalRequestId: accessChanges.approvalRequestId,
    })
    .from(accessChanges)
    .innerJoin(target, eq(target.id, accessChanges.targetUserId))
    .leftJoin(roles, eq(roles.id, accessChanges.roleId))
    .leftJoin(legalEntities, eq(legalEntities.id, accessChanges.scopeRef))
    .leftJoin(departments, eq(departments.id, accessChanges.scopeRef))
    .leftJoin(proposer, eq(proposer.id, accessChanges.proposedBy))
    .leftJoin(decider, eq(decider.id, accessChanges.decidedBy))
    .where(and(eq(accessChanges.id, changeId), eq(accessChanges.orgId, s.actor.orgId)));
  if (!row) throw new NotFoundError('errors.access.notFound');
  const reader =
    grantsFor(s.actor, 'core.user.manage').some((g) => g.scopeType === 'all') ||
    grantsFor(s.actor, 'core.role.manage').some((g) => g.scopeType === 'all');
  if (!reader) {
    if (!row.approvalRequestId) throw new NotFoundError('errors.access.notFound');
    // Throws NotFound unless the viewer may read the request (its maker, approvers, readers).
    await getVisibleRequest(s, row.approvalRequestId);
  }
  const today = await orgToday(s.tx, s.actor.orgId);
  const eligible = await eligibleApprovers(s.tx, s.actor.orgId, today, [
    row.proposedById,
    row.targetUserId,
  ]);
  const linkShown =
    row.kind === 'recover'
      ? await withOwnerRights(s.tx, async () => {
          const [link] = await s.tx
            .select({ id: loginInvitations.id })
            .from(loginInvitations)
            .where(eq(loginInvitations.accessChangeId, row.id));
          return Boolean(link);
        })
      : false;
  const value =
    row.newValue === null
      ? null
      : row.kind === 'change_phone'
        ? maskPhone(row.newValue)
        : row.newValue;
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    targetUserId: row.targetUserId,
    targetName: row.targetName,
    roleName: row.roleName,
    scopeLabel:
      row.scopeType === 'entity'
        ? row.entityCode
        : row.scopeType === 'department'
          ? row.departmentName
          : null,
    scopeType: row.scopeType,
    newValue: value,
    reason: row.reason,
    proposedBy: row.proposedBy,
    decidedBy: row.decidedBy,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
    appliedAt: row.appliedAt,
    needsSecondUser: row.needsSecondUser,
    approvalRequestId: row.approvalRequestId,
    /** The viewer may approve or reject it now. */
    canDecide: row.status === 'pending' && eligible.includes(me),
    /** Nobody but the proposer and the person could decide it: the screen says who is needed. */
    noSecondUser: row.status === 'pending' && eligible.length === 0,
    canWithdraw: row.status === 'pending' && row.proposedById === me,
    linkWaiting:
      row.kind === 'recover' && row.status === 'applied' && row.decidedById === me && !linkShown,
  };
}
