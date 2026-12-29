import { and, eq, gte, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  accessChanges,
  accounts,
  departments,
  orgs,
  legalEntities,
  roleAssignments,
  roles,
  twoFactors,
  users,
  type Executor,
} from '@solarhr/db';
import type { ScopedSession } from '../../access/scope';
import { submitForApproval } from '../../approvals/engine';
import { defineApprovalEntity, registerApproverResolver } from '../../approvals/registry';
import { writeAudit } from '../../audit/audit';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../../errors';
import { notify } from '../../notifications/service';
import { PHONE_E164 } from '../auth';
import { isOnlyAdministrator, lockAdministrators } from '../provision';
import { accessEvents, changeWords } from './events';
import { cancelInvitations, passwordEverSet } from './invitations';
import {
  actorUserId,
  ADMIN_ROLE_KEY,
  eligibleApprovers,
  endSessions,
  loadLogin,
  orgToday,
  previousDay,
  requireOrgWide,
  STARTER_ROLE_KEY,
  underChange,
  withOwnerRights,
  type LoginFacts,
} from './shared';

/*
 * Changes to someone's access. Roles are given and taken away by two people: one proposes, another
 * approves through the approval engine. The account actions (disable, enable, end sessions, reset the
 * second factor, change the phone or e-mail) need a second user when the login is guarded (it holds
 * a sensitive role, or a module guards it); a recovery always does. Nobody proposes or approves a
 * change to their own access, and the last administrator cannot be removed or disabled.
 *
 * The approver of any access change is someone who holds `core.role.manage` org-wide or the director
 * role, other than the proposer and the person concerned. When nobody like that exists the proposal
 * is refused in words at once: it never waits silently.
 */

export const ACCESS_CHANGE_ENTITY = 'core.access_change';
const RESOLVER = 'access_second_user';

export type AccountAction =
  | 'disable'
  | 'enable'
  | 'end_sessions'
  | 'reset_two_factor'
  | 'change_phone'
  | 'change_email'
  | 'recover';

export const ACCOUNT_ACTIONS: readonly AccountAction[] = [
  'disable',
  'enable',
  'end_sessions',
  'reset_two_factor',
  'change_phone',
  'change_email',
  'recover',
];

export type ScopeChoice =
  | { scopeType: 'all' }
  | { scopeType: 'entity'; scopeRef: string }
  | { scopeType: 'department'; scopeRef: string };

export interface ProposalResult {
  changeId: string;
  /** `applied` at once (one user was enough), or `pending` a second user's approval. */
  status: 'applied' | 'pending';
  approvalRequestId: string | null;
}

type ChangeRow = typeof accessChanges.$inferSelect;

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/* ---------------------------------------------------------------- approval engine wiring */

registerApproverResolver(RESOLVER, async ({ session, request, facts, onDate }) =>
  eligibleApprovers(session.tx, session.actor.orgId, onDate, [
    request.makerId,
    request.submittedBy,
    typeof facts.subjectId === 'string' ? facts.subjectId : null,
  ]),
);

defineApprovalEntity({
  entityType: ACCESS_CHANGE_ENTITY,
  subject: 'person',
  onApproved: async ({ session, request }) => {
    const change = await lockChange(session.tx, session.actor.orgId, request.entityId);
    if (change.status !== 'pending') throw new ConflictError('errors.access.notPending');
    const approver = actorUserId(session.actor);
    const today = await orgToday(session.tx, session.actor.orgId);
    const eligible = await eligibleApprovers(session.tx, session.actor.orgId, today, [
      change.proposedBy,
      change.targetUserId,
    ]);
    if (!eligible.includes(approver)) throw new AccessDeniedError('errors.access.notEligible');
    const now = new Date();
    await withOwnerRights(session.tx, () =>
      session.tx
        .update(accessChanges)
        .set({ status: 'approved', decidedBy: approver, decidedAt: now })
        .where(eq(accessChanges.id, change.id)),
    );
    const login = await loadLogin(session, change.targetUserId);
    await applyChange(session, { ...change, decidedBy: approver }, login, now);
  },
  onRejected: async ({ session, request }) => closeChange(session, request.entityId, 'rejected'),
  // Never sent back: there is nothing to edit and resubmit, and a resubmitted request could not be
  // approved. The second user rejects it (with the reason) and it is proposed again if needed.
  onSentBack: async () => {
    throw new ConflictError('errors.access.noSendBack');
  },
  onWithdrawn: async ({ session, request }) => closeChange(session, request.entityId, 'withdrawn'),
});

async function lockChange(tx: Executor, orgId: string, id: string): Promise<ChangeRow> {
  const [change] = await withOwnerRights(tx, () =>
    tx
      .select()
      .from(accessChanges)
      .where(and(eq(accessChanges.id, id), eq(accessChanges.orgId, orgId)))
      .for('update'),
  );
  if (!change) throw new NotFoundError('errors.access.notFound');
  return change;
}

async function closeChange(s: ScopedSession, id: string, status: 'rejected' | 'withdrawn') {
  const change = await lockChange(s.tx, s.actor.orgId, id);
  if (change.status !== 'pending') return;
  await withOwnerRights(s.tx, () =>
    s.tx
      .update(accessChanges)
      .set({
        status,
        newValue: null,
        ...(status === 'rejected' ? { decidedBy: s.actor.userId, decidedAt: new Date() } : {}),
      })
      .where(eq(accessChanges.id, id)),
  );
}

/**
 * The one step of the access-change workflow (shipped as reference data, `seed/access.ts`): its
 * approver is resolved here, and `onApproved` checks the actual approver again.
 */
export const ACCESS_APPROVAL_STEP = {
  name: 'Second user',
  approver: { kind: 'resolver' as const, ref: RESOLVER },
  slaHours: 48,
};

/* ---------------------------------------------------------------- proposals */

async function userName(tx: Executor, id: string | null): Promise<string> {
  if (!id) return 'SolarHR';
  const [row] = await tx.select({ name: users.name }).from(users).where(eq(users.id, id));
  return row?.name ?? 'SolarHR';
}

async function assertNoOpenChange(s: ScopedSession, where: Parameters<typeof and>[number]) {
  const [open] = await s.tx
    .select({ id: accessChanges.id })
    .from(accessChanges)
    .where(and(eq(accessChanges.orgId, s.actor.orgId), eq(accessChanges.status, 'pending'), where));
  if (open) throw new ConflictError('errors.access.alreadyPending');
}

/** Refuses at once, in words, when nobody could approve the change. */
async function assertSecondUserExists(s: ScopedSession, me: string, targetUserId: string) {
  const today = await orgToday(s.tx, s.actor.orgId);
  const eligible = await eligibleApprovers(s.tx, s.actor.orgId, today, [me, targetUserId]);
  if (eligible.length === 0) throw new ConflictError('errors.access.noSecondUser');
}

async function submit(
  s: ScopedSession,
  values: Omit<typeof accessChanges.$inferInsert, 'orgId' | 'status' | 'proposedBy'>,
  title: string,
): Promise<ProposalResult> {
  const me = actorUserId(s.actor);
  await assertSecondUserExists(s, me, values.targetUserId);
  const now = new Date();
  const [change] = await withOwnerRights(s.tx, () =>
    s.tx
      .insert(accessChanges)
      .values({
        ...values,
        orgId: s.actor.orgId,
        status: 'pending',
        needsSecondUser: true,
        proposedBy: me,
        createdAt: now,
      })
      .returning(),
  );
  const request = await submitForApproval(s, {
    entityType: ACCESS_CHANGE_ENTITY,
    entityId: change!.id,
    makerId: me,
    title,
    facts: { subjectId: values.targetUserId },
  });
  await withOwnerRights(s.tx, () =>
    s.tx
      .update(accessChanges)
      .set({ approvalRequestId: request.id })
      .where(eq(accessChanges.id, change!.id)),
  );
  await writeAudit(s.tx, s.actor, {
    action: 'access.change_proposed',
    entityType: 'core.user',
    entityId: values.targetUserId,
    metadata: { changeId: change!.id, kind: values.kind, approvalRequestId: request.id },
  });
  await notify(s, {
    event: accessEvents.proposed,
    recipients: [values.targetUserId],
    vars: { actorName: await userName(s.tx, me), change: changeWords[values.kind] ?? values.kind },
    link: { path: '/staff/account/access' },
  });
  return { changeId: change!.id, status: 'pending', approvalRequestId: request.id };
}

function assertNotOwn(me: string, target: string) {
  if (me === target) throw new AccessDeniedError('errors.access.ownAccess');
}

/** The login's phone or e-mail was changed in the last seven days (the database's own answer). */
async function contactRecentlyChanged(tx: Executor, orgId: string, userId: string) {
  const result = await tx.execute<{ recent: boolean }>(
    sql`select access_contact_recently_changed(${orgId}::uuid, ${userId}::uuid) as recent`,
  );
  return result.rows[0]?.recent === true;
}

async function assertNotLastAdministrator(tx: Executor, orgId: string, userId: string) {
  // One at a time per organisation (the exit flow takes the same lock).
  await lockAdministrators(tx, orgId);
  const today = await orgToday(tx, orgId);
  if (await isOnlyAdministrator(tx, orgId, userId, today)) {
    throw new ConflictError('errors.access.lastAdministrator');
  }
}

async function validateScope(s: ScopedSession, scope: ScopeChoice): Promise<string | null> {
  if (scope.scopeType === 'all') return null;
  const [row] =
    scope.scopeType === 'entity'
      ? await s.tx
          .select({ id: legalEntities.id })
          .from(legalEntities)
          .where(and(eq(legalEntities.id, scope.scopeRef), eq(legalEntities.orgId, s.actor.orgId)))
      : await s.tx
          .select({ id: departments.id })
          .from(departments)
          .where(and(eq(departments.id, scope.scopeRef), eq(departments.orgId, s.actor.orgId)));
  if (!row) throw new ValidationError('errors.access.scope');
  return row.id;
}

/**
 * Proposes giving a role, at a scope. Needs `core.role.manage` org-wide. A role beyond the employee
 * starter role is refused until the person has set their password and enrolled their second factor
 * (so a login whose invitation someone else used cannot be raised).
 */
export async function proposeRoleGrant(
  s: ScopedSession,
  input: { userId: string; roleKey: string; scope: ScopeChoice; reason?: string | null },
): Promise<ProposalResult> {
  requireOrgWide(s.actor, 'core.role.manage');
  const me = actorUserId(s.actor);
  assertNotOwn(me, input.userId);
  const login = await loadLogin(s, input.userId);
  if (login.status !== 'active') throw new ConflictError('errors.access.disabled');
  const [role] = await s.tx
    .select({ id: roles.id, key: roles.key, name: roles.name })
    .from(roles)
    .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, input.roleKey)));
  if (!role || role.key === 'candidate') throw new NotFoundError('errors.access.roleNotFound');
  if (role.key !== STARTER_ROLE_KEY && !(login.hasPassword && login.twoFactorEnabled)) {
    throw new ConflictError('errors.access.notEnrolled');
  }
  if (role.key === ADMIN_ROLE_KEY && input.scope.scopeType !== 'all') {
    throw new ValidationError('errors.access.adminScope');
  }
  const scopeRef = await validateScope(s, input.scope);
  const today = await orgToday(s.tx, s.actor.orgId);
  const [held] = await s.tx
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.orgId, s.actor.orgId),
        eq(roleAssignments.userId, input.userId),
        eq(roleAssignments.roleId, role.id),
        eq(roleAssignments.scopeType, input.scope.scopeType),
        scopeRef ? eq(roleAssignments.scopeRef, scopeRef) : isNull(roleAssignments.scopeRef),
        or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
      ),
    );
  if (held) throw new ConflictError('errors.access.alreadyHeld');
  await assertNoOpenChange(
    s,
    and(
      eq(accessChanges.targetUserId, input.userId),
      eq(accessChanges.kind, 'role_grant'),
      eq(accessChanges.roleId, role.id),
    ),
  );
  return submit(
    s,
    {
      targetUserId: input.userId,
      kind: 'role_grant',
      roleId: role.id,
      scopeType: input.scope.scopeType,
      scopeRef,
      reason: input.reason?.trim() || null,
    },
    `Give ${role.name} to ${login.name}`,
  );
}

/** Proposes ending one of a person's role assignments. Needs `core.role.manage` org-wide. */
export async function proposeRoleRemoval(
  s: ScopedSession,
  input: { userId: string; assignmentId: string; reason?: string | null },
): Promise<ProposalResult> {
  requireOrgWide(s.actor, 'core.role.manage');
  const me = actorUserId(s.actor);
  assertNotOwn(me, input.userId);
  const login = await loadLogin(s, input.userId);
  const today = await orgToday(s.tx, s.actor.orgId);
  const [assignment] = await s.tx
    .select({ id: roleAssignments.id, roleId: roles.id, key: roles.key, name: roles.name })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .where(
      and(
        eq(roleAssignments.id, input.assignmentId),
        eq(roleAssignments.orgId, s.actor.orgId),
        eq(roleAssignments.userId, input.userId),
        or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
      ),
    );
  if (!assignment) throw new NotFoundError('errors.access.notFound');
  if (assignment.key === ADMIN_ROLE_KEY) {
    await assertNotLastAdministrator(s.tx, s.actor.orgId, input.userId);
  }
  await assertNoOpenChange(s, eq(accessChanges.roleAssignmentId, assignment.id));
  return submit(
    s,
    {
      targetUserId: input.userId,
      kind: 'role_remove',
      roleId: assignment.roleId,
      roleAssignmentId: assignment.id,
      reason: input.reason?.trim() || null,
    },
    `Take ${assignment.name} away from ${login.name}`,
  );
}

const actionTitles: Record<AccountAction, string> = {
  disable: 'Disable the login of',
  enable: 'Enable the login of',
  end_sessions: 'Sign out everywhere:',
  reset_two_factor: 'Reset the second factor of',
  change_phone: 'Change the phone number of',
  change_email: 'Change the e-mail address of',
  recover: 'Recover the login of',
};

/**
 * An action on another person's login. Needs `core.user.manage` org-wide; never on one's own login.
 * Applied at once when the login is not guarded; otherwise (and always for a recovery) it waits for a
 * second user. Every one is audited and told to the person at the contact they had before.
 */
export async function proposeAccountAction(
  s: ScopedSession,
  input: { userId: string; action: AccountAction; value?: string | null; reason?: string | null },
): Promise<ProposalResult> {
  requireOrgWide(s.actor, 'core.user.manage');
  const me = actorUserId(s.actor);
  assertNotOwn(me, input.userId);
  if (!ACCOUNT_ACTIONS.includes(input.action)) throw new ValidationError('errors.access.action');
  const login = await loadLogin(s, input.userId);
  const value = await validateAction(s, login, input.action, input.value ?? null);
  await assertNoOpenChange(
    s,
    and(eq(accessChanges.targetUserId, input.userId), eq(accessChanges.kind, input.action)),
  );
  const values = {
    targetUserId: input.userId,
    kind: input.action,
    newValue: value,
    reason: input.reason?.trim() || null,
  } as const;
  // A second user for a guarded login; always for a recovery; and for a second-factor reset of a
  // login whose phone or e-mail was changed in the last seven days, so that one person cannot change
  // the contact and then take the sign-in.
  if (
    input.action === 'recover' ||
    login.guarded ||
    (input.action === 'reset_two_factor' &&
      (await contactRecentlyChanged(s.tx, s.actor.orgId, login.id)))
  ) {
    return submit(s, values, `${actionTitles[input.action]} ${login.name}`);
  }
  const now = new Date();
  const [change] = await withOwnerRights(s.tx, () =>
    s.tx
      .insert(accessChanges)
      .values({
        ...values,
        orgId: s.actor.orgId,
        status: 'approved',
        needsSecondUser: false,
        proposedBy: me,
        createdAt: now,
      })
      .returning(),
  );
  await applyChange(s, change!, login, now);
  return { changeId: change!.id, status: 'applied', approvalRequestId: null };
}

async function validateAction(
  s: ScopedSession,
  login: LoginFacts,
  action: AccountAction,
  raw: string | null,
): Promise<string | null> {
  switch (action) {
    case 'disable':
      if (login.status !== 'active') throw new ConflictError('errors.access.alreadyDisabled');
      await assertNotLastAdministrator(s.tx, s.actor.orgId, login.id);
      return null;
    case 'enable':
      if (login.status !== 'disabled') throw new ConflictError('errors.access.notDisabled');
      return null;
    case 'reset_two_factor':
      if (!login.twoFactorEnabled) throw new ConflictError('errors.access.noTwoFactor');
      return null;
    case 'recover':
      // For a lost password; also the way back for a login invited once already, or a guarded one.
      if (!login.hasPassword && !login.guarded && !(await passwordEverSet(s.tx, login.id))) {
        throw new ConflictError('errors.access.noPassword');
      }
      return null;
    case 'change_phone': {
      const phone = raw?.trim() ?? '';
      if (!PHONE_E164.test(phone)) throw new ValidationError('errors.access.phone');
      if (phone === login.phoneNumber) throw new ConflictError('errors.access.sameValue');
      await assertFree(s, eq(users.phoneNumber, phone), 'errors.access.phoneTaken');
      return phone;
    }
    case 'change_email': {
      const email = raw?.trim().toLowerCase() ?? '';
      if (!EMAIL.test(email)) throw new ValidationError('errors.access.email');
      if (email === login.email) throw new ConflictError('errors.access.sameValue');
      await assertFree(s, eq(users.email, email), 'errors.access.emailTaken');
      return email;
    }
    default:
      return null;
  }
}

/** Logins of every organisation share one table: the check runs with the owner's rights. */
async function assertFree(s: ScopedSession, where: ReturnType<typeof eq>, code: string) {
  const [taken] = await withOwnerRights(s.tx, () =>
    s.tx.select({ id: users.id }).from(users).where(where).limit(1),
  );
  if (taken) throw new ConflictError(code);
}

/* ---------------------------------------------------------------- the first appointment */

/** What the audit entry and both people's history say about the first appointment, for ever. */
export const FIRST_APPOINTMENT_WORDS =
  'Made by one person alone: the only administrator appointed a second administrator with no second user to approve it, as the first appointment allows once.';

export interface FirstAppointmentState {
  /** The actor may appoint now: they are the only administrator and nobody else ever was one. */
  available: boolean;
  /**
   * When a second person first held the administrator role (`orgs.first_appointment_at`, set by a
   * trigger whatever the route), and the first appointment itself if that was the route.
   */
  done: {
    changeId: string | null;
    byUserId: string | null;
    toUserId: string | null;
    at: Date;
  } | null;
}

async function adminHolders(tx: Executor, orgId: string, today: string): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ userId: roleAssignments.userId })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roles.key, ADMIN_ROLE_KEY),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
        lte(roleAssignments.effectiveFrom, today),
        or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
      ),
    );
  return rows.map((row) => row.userId);
}

export async function firstAppointmentState(
  s: ScopedSession,
  options: { lock?: boolean } = {},
): Promise<FirstAppointmentState> {
  // Locked when about to appoint: two appointments at once (two tabs) take turns, and the second
  // finds the mark the first one's role assignment set.
  const query = s.tx
    .select({ at: orgs.firstAppointmentAt })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  const [org] = options.lock ? await query.for('update') : await query;
  if (org?.at) {
    const [made] = await s.tx
      .select()
      .from(accessChanges)
      .where(
        and(eq(accessChanges.orgId, s.actor.orgId), eq(accessChanges.kind, 'first_appointment')),
      );
    return {
      available: false,
      done: {
        changeId: made?.id ?? null,
        byUserId: made?.proposedBy ?? null,
        toUserId: made?.targetUserId ?? null,
        at: made?.createdAt ?? org.at,
      },
    };
  }
  // Nobody but one person ever held the administrator role here: if that is the actor, now, they
  // may appoint one more alone.
  const today = await orgToday(s.tx, s.actor.orgId);
  const admins = await adminHolders(s.tx, s.actor.orgId, today);
  return {
    available: s.actor.userId !== null && admins.length === 1 && admins[0] === s.actor.userId,
    done: null,
  };
}

/**
 * The first administrator appoints exactly one further administrator alone, once: there is nobody
 * else to approve it. Audited and shown as such for ever; from then on every access change needs two
 * users. The person must have set their password and enrolled their second factor.
 */
export async function appointFirstAdministrator(
  s: ScopedSession,
  userId: string,
): Promise<{ changeId: string }> {
  requireOrgWide(s.actor, 'core.role.manage');
  const me = actorUserId(s.actor);
  assertNotOwn(me, userId);
  const state = await firstAppointmentState(s, { lock: true });
  if (state.done) throw new ConflictError('errors.access.firstAppointmentDone');
  if (!state.available) throw new AccessDeniedError('errors.access.notFirstAdministrator');
  const login = await loadLogin(s, userId);
  if (login.status !== 'active') throw new ConflictError('errors.access.disabled');
  if (!(login.hasPassword && login.twoFactorEnabled)) {
    throw new ConflictError('errors.access.notEnrolled');
  }
  const [role] = await s.tx
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, ADMIN_ROLE_KEY)));
  if (!role) throw new NotFoundError('errors.access.roleNotFound');
  const today = await orgToday(s.tx, s.actor.orgId);
  const now = new Date();
  // The unique index (one first appointment per organisation) refuses a second one, also in a race.
  const [change] = await withOwnerRights(s.tx, () =>
    s.tx
      .insert(accessChanges)
      .values({
        orgId: s.actor.orgId,
        targetUserId: userId,
        kind: 'first_appointment',
        status: 'approved',
        roleId: role.id,
        scopeType: 'all',
        proposedBy: me,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: accessChanges.id }),
  );
  if (!change) throw new ConflictError('errors.access.firstAppointmentDone');
  // Written by the application role under the named change: the role_assignments trigger checks it.
  await underChange(s.tx, change.id, () =>
    s.tx.insert(roleAssignments).values({
      orgId: s.actor.orgId,
      userId,
      roleId: role.id,
      scopeType: 'all',
      effectiveFrom: today,
      createdBy: me,
      updatedBy: me,
    }),
  );
  await withOwnerRights(s.tx, async () => {
    await s.tx
      .update(accessChanges)
      .set({ status: 'applied', appliedAt: now })
      .where(eq(accessChanges.id, change.id));
    await writeAudit(s.tx, s.actor, {
      action: 'access.first_appointment',
      entityType: 'core.user',
      entityId: userId,
      metadata: {
        changeId: change.id,
        role: ADMIN_ROLE_KEY,
        alone: true,
        appointedBy: me,
        // The record itself says it in words; screens show the translated `access.*.aloneWords`.
        words: FIRST_APPOINTMENT_WORDS,
      },
    });
  });
  const changeId = change.id;
  await notify(s, {
    event: accessEvents.changed,
    recipients: [userId],
    vars: { actorName: await userName(s.tx, me), change: changeWords.first_appointment },
    link: { path: '/staff/account/access' },
  });
  return { changeId };
}

/* ---------------------------------------------------------------- applying a change */

/**
 * Applies an approved change on `s` (the proposer's session when one user was enough, the
 * approver's otherwise), audits it, tells the person, and marks it applied. Checks that could have
 * changed since the proposal (the last administrator, a taken number) are made again here.
 */
async function applyChange(
  s: ScopedSession,
  change: ChangeRow,
  login: LoginFacts,
  now: Date,
): Promise<void> {
  const tx = s.tx;
  const orgId = s.actor.orgId;
  const today = await orgToday(tx, orgId);
  const proposer = await userName(tx, change.proposedBy);
  const actorName = change.decidedBy
    ? `${proposer} (approved by ${await userName(tx, change.decidedBy)})`
    : proposer;
  const tell = () =>
    notify(s, {
      event: accessEvents.changed,
      recipients: [change.targetUserId],
      vars: { actorName, change: changeWords[change.kind] ?? change.kind },
      link: { path: '/staff/account/access' },
    });
  // Changes to the login row go through the application role, so the `users` trigger sees them.
  const updateLogin = (patch: Partial<typeof users.$inferInsert>) =>
    underChange(tx, change.id, () =>
      tx
        .update(users)
        .set({ ...patch, updatedAt: now })
        .where(and(eq(users.id, change.targetUserId), eq(users.orgId, orgId))),
    );
  const metadata: Record<string, unknown> = {
    changeId: change.id,
    kind: change.kind,
    proposedBy: change.proposedBy,
    approvedBy: change.decidedBy,
    secondUser: change.needsSecondUser,
  };

  switch (change.kind) {
    case 'role_grant': {
      // What could have changed while it waited: the person left, lost their sign-in, or already holds it.
      if (login.status !== 'active') throw new ConflictError('errors.access.disabled');
      const [role] = await tx
        .select({ key: roles.key })
        .from(roles)
        .where(eq(roles.id, change.roleId!));
      if (role?.key !== STARTER_ROLE_KEY && !(login.hasPassword && login.twoFactorEnabled)) {
        throw new ConflictError('errors.access.notEnrolled');
      }
      const [held] = await tx
        .select({ id: roleAssignments.id })
        .from(roleAssignments)
        .where(
          and(
            eq(roleAssignments.userId, change.targetUserId),
            eq(roleAssignments.roleId, change.roleId!),
            eq(roleAssignments.scopeType, change.scopeType!),
            change.scopeRef
              ? eq(roleAssignments.scopeRef, change.scopeRef)
              : isNull(roleAssignments.scopeRef),
            or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
          ),
        );
      if (held) throw new ConflictError('errors.access.alreadyHeld');
      // Written by the application role under the named change: the role_assignments trigger checks it.
      await underChange(tx, change.id, () =>
        tx.insert(roleAssignments).values({
          orgId,
          userId: change.targetUserId,
          roleId: change.roleId!,
          scopeType: change.scopeType!,
          scopeRef: change.scopeRef,
          effectiveFrom: today,
          createdBy: change.proposedBy,
          updatedBy: change.decidedBy,
        }),
      );
      metadata['roleId'] = change.roleId;
      metadata['scopeType'] = change.scopeType;
      metadata['scopeRef'] = change.scopeRef;
      await tell();
      break;
    }
    case 'role_remove': {
      const [assignment] = await tx
        .select({
          id: roleAssignments.id,
          from: roleAssignments.effectiveFrom,
          to: roleAssignments.effectiveTo,
          key: roles.key,
        })
        .from(roleAssignments)
        .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
        .where(eq(roleAssignments.id, change.roleAssignmentId!));
      if (!assignment) throw new NotFoundError('errors.access.notFound');
      // Ended meanwhile (an exit, another removal): its history is not rewritten.
      if (assignment.to !== null && assignment.to < today) {
        throw new ConflictError('errors.access.notRunning');
      }
      if (assignment.key === ADMIN_ROLE_KEY) {
        await assertNotLastAdministrator(tx, orgId, change.targetUserId);
      }
      // By the application role under the named change, so the role_assignments trigger checks it. It
      // ends yesterday, so it is gone from today's first request (and the sessions end below). One
      // that had not started before today is removed.
      await underChange(tx, change.id, async () => {
        if (assignment.from >= today) {
          await tx.delete(roleAssignments).where(eq(roleAssignments.id, assignment.id));
        } else {
          await tx
            .update(roleAssignments)
            .set({ effectiveTo: previousDay(today), updatedBy: change.decidedBy, updatedAt: now })
            .where(eq(roleAssignments.id, assignment.id));
        }
      });
      metadata['roleAssignmentId'] = assignment.id;
      await tell();
      await endSessions(tx, s.actor, change.targetUserId, 'role_remove');
      break;
    }
    case 'disable': {
      await assertNotLastAdministrator(tx, orgId, change.targetUserId);
      await tell(); // before: a disabled login is not told anything.
      await updateLogin({ status: 'disabled' });
      await cancelInvitations(tx, s.actor, change.targetUserId, 'disabled', now);
      await endSessions(tx, s.actor, change.targetUserId, 'disable');
      break;
    }
    case 'enable': {
      await updateLogin({ status: 'active' });
      await tell();
      break;
    }
    case 'end_sessions': {
      await tell();
      metadata['sessionsEnded'] = await endSessions(
        tx,
        s.actor,
        change.targetUserId,
        'end_sessions',
      );
      break;
    }
    case 'reset_two_factor': {
      await tell();
      await updateLogin({ twoFactorEnabled: false });
      await withOwnerRights(tx, () =>
        tx.delete(twoFactors).where(eq(twoFactors.userId, change.targetUserId)),
      );
      await endSessions(tx, s.actor, change.targetUserId, 'reset_two_factor');
      break;
    }
    case 'change_phone':
    case 'change_email': {
      const value = change.newValue;
      if (!value) throw new ConflictError('errors.access.sameValue');
      const phone = change.kind === 'change_phone';
      await assertFree(
        s,
        phone ? eq(users.phoneNumber, value) : eq(users.email, value),
        phone ? 'errors.access.phoneTaken' : 'errors.access.emailTaken',
      );
      // Told first, so the message goes to the number and address the person had until now.
      await tell();
      // The trigger marks the new number or address unverified: no phone code reaches it until the
      // person verifies it themselves.
      await updateLogin(phone ? { phoneNumber: value } : { email: value });
      await endSessions(tx, s.actor, change.targetUserId, change.kind);
      break;
    }
    case 'recover': {
      await tell();
      await withOwnerRights(tx, () =>
        tx
          .update(accounts)
          .set({ password: null, updatedAt: now })
          .where(
            and(eq(accounts.userId, change.targetUserId), eq(accounts.providerId, 'credential')),
          ),
      );
      await cancelInvitations(tx, s.actor, change.targetUserId, 'recovered', now);
      await endSessions(tx, s.actor, change.targetUserId, 'recover');
      break;
    }
    default:
      throw new ValidationError('errors.access.action');
  }

  await withOwnerRights(tx, async () => {
    await tx
      .update(accessChanges)
      .set({ status: 'applied', appliedAt: now, newValue: null })
      .where(eq(accessChanges.id, change.id));
    await writeAudit(tx, s.actor, {
      action: `access.${change.kind}`,
      entityType: 'core.user',
      entityId: change.targetUserId,
      before: { status: login.status, twoFactorEnabled: login.twoFactorEnabled },
      metadata,
    });
  });
}

/** Pending changes of these logins (for reads and the go-live checklist). */
export async function pendingChanges(s: ScopedSession, userIds: readonly string[]) {
  if (userIds.length === 0) return [];
  return s.tx
    .select()
    .from(accessChanges)
    .where(
      and(
        eq(accessChanges.orgId, s.actor.orgId),
        eq(accessChanges.status, 'pending'),
        inArray(accessChanges.targetUserId, [...userIds]),
      ),
    );
}
