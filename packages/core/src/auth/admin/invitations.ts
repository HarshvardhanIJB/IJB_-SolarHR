import { createHash, randomBytes } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { and, desc, eq, gt, isNotNull, isNull } from '@solarhr/db/orm';
import {
  accessChanges,
  accounts,
  loginInvitations,
  users,
  type Database,
  type Executor,
} from '@solarhr/db';
import type { Actor, RequestMeta } from '../../access/actor';
import type { ScopedSession } from '../../access/scope';
import { writeAudit } from '../../audit/audit';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../../errors';
import { registeredChannelSender } from '../../notifications/channels';
import { safeErrorText } from '../../notifications/delivery';
import { defaultAuthPolicy } from '../auth';
import {
  actorUserId,
  eligibleApprovers,
  endSessions,
  loadLogin,
  orgToday,
  requireOrgWide,
  withOwnerRights,
} from './shared';

/*
 * First sign-in without an SMS or e-mail provider: a one-time invitation link. The token is 32 random
 * bytes; only its SHA-256 is stored. It is shown once (to the administrator who made it, or for a
 * recovery to the second user who approved it), is used once, and lapses after 72 hours. Using it
 * sets the first password; the organisation's two-factor rule then holds the person at enrolment
 * before anything else. With an e-mail provider set up, the link is sent to the person instead and
 * nobody sees it.
 */

export const INVITATION_HOURS = 72;
/** The screen that takes the token. The token goes after `#`, so it never reaches a server log. */
export const INVITATION_PATH = '/staff/invitation';
const MAX_PASSWORD_LENGTH = 128;

export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export interface IssuedInvitation {
  invitationId: string;
  expiresAt: Date;
  /** The token, when it is to be handed over; null when it was sent to the person. */
  token: string | null;
  /** `INVITATION_PATH#<token>`, or null when sent. */
  link: string | null;
  sentTo: 'email' | null;
  /** True when the e-mail was tried and did not go: the link is handed over instead. */
  sendFailed: boolean;
}

export interface IssueOptions {
  /** The recovery this link belongs to. */
  accessChangeId?: string | null;
  /** The site's address, for a link sent by e-mail (APP_URL). */
  appUrl?: string | undefined;
  now?: Date;
}

/**
 * Makes an invitation for `userId` on the caller's transaction: earlier unused ones are cancelled
 * (audited), the new one audited with who made it. Callers check authority first.
 */
export async function issueInvitation(
  tx: Executor,
  actor: Actor,
  userId: string,
  options: IssueOptions = {},
): Promise<IssuedInvitation> {
  const now = options.now ?? new Date();
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + INVITATION_HOURS * 3600_000);
  return withOwnerRights(tx, async () => {
    const cancelled = await tx
      .update(loginInvitations)
      .set({ cancelledAt: now })
      .where(
        and(
          eq(loginInvitations.orgId, actor.orgId),
          eq(loginInvitations.userId, userId),
          isNull(loginInvitations.usedAt),
          isNull(loginInvitations.cancelledAt),
        ),
      )
      .returning({ id: loginInvitations.id });
    for (const row of cancelled) {
      await writeAudit(tx, actor, {
        action: 'access.invitation_cancelled',
        entityType: 'core.user',
        entityId: userId,
        metadata: { invitationId: row.id, reason: 'replaced' },
      });
    }
    const [invitation] = await tx
      .insert(loginInvitations)
      .values({
        orgId: actor.orgId,
        userId,
        tokenHash: hashInvitationToken(token),
        createdBy: actor.userId,
        accessChangeId: options.accessChangeId ?? null,
        expiresAt,
        createdAt: now,
      })
      .returning({ id: loginInvitations.id });

    // A recovery's link is never e-mailed: the address may be the one somebody just changed. It is
    // shown once to the second user who approved the recovery, always.
    const email = options.accessChangeId ? undefined : registeredChannelSender('email');
    let sentTo: 'email' | null = null;
    let sendFailed = false;
    if (email && options.appUrl) {
      const [user] = await tx
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, userId));
      if (user) {
        try {
          await email.send({
            deliveryId: invitation!.id,
            channel: 'email',
            to: user.email,
            subject: 'Set up your SolarHR sign-in',
            body: `Open this link within ${INVITATION_HOURS} hours to choose your password, then set up your second factor: ${new URL(INVITATION_PATH, options.appUrl).toString()}#${token}`,
          });
          sentTo = 'email';
        } catch (error) {
          // The invitation stands: its link goes to whoever made it, as on a site with no e-mail.
          sendFailed = true;
          console.warn(`[access] invitation e-mail not sent: ${safeErrorText(error)}`);
        }
      }
    }
    await writeAudit(tx, actor, {
      action: 'access.invitation_created',
      entityType: 'core.user',
      entityId: userId,
      metadata: {
        invitationId: invitation!.id,
        expiresAt: expiresAt.toISOString(),
        replaced: cancelled.length,
        accessChangeId: options.accessChangeId ?? null,
        sentTo,
        ...(sendFailed ? { sendFailed } : {}),
      },
    });
    return {
      invitationId: invitation!.id,
      expiresAt,
      token: sentTo ? null : token,
      link: sentTo ? null : `${INVITATION_PATH}#${token}`,
      sentTo,
      sendFailed,
    };
  });
}

/**
 * An invitation for a login that has never had a password (made by `createLoginsFor`, a joining, or
 * one whose first link lapsed). A login with a password is recovered instead (two users).
 * Needs `core.user.manage` org-wide; never for one's own login.
 */
export async function createInvitation(
  s: ScopedSession,
  userId: string,
  options: Omit<IssueOptions, 'accessChangeId'> = {},
): Promise<IssuedInvitation> {
  requireOrgWide(s.actor, 'core.user.manage');
  const me = actorUserId(s.actor);
  if (me === userId) throw new AccessDeniedError('errors.access.ownAccess');
  // One invitation made at a time per login: two at once would each cancel nothing and both live.
  await s.tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.orgId, s.actor.orgId)))
    .for('update');
  const login = await loadLogin(s, userId);
  if (login.status !== 'active') throw new ConflictError('errors.access.disabled');
  // A login whose password was ever set (an invitation used, or a recovery that cleared it) is never
  // invited by one person again: that would hand the inviter someone's account. It is recovered, by
  // two users, and its link goes to the second. A guarded login is recovered the same way.
  if (login.hasPassword || (await passwordEverSet(s.tx, userId))) {
    throw new ConflictError('errors.access.hasPassword');
  }
  if (login.guarded) throw new ConflictError('errors.access.guardedInvite');
  const now = options.now ?? new Date();
  const issued = await issueInvitation(s.tx, s.actor, userId, options);
  await withOwnerRights(s.tx, () =>
    s.tx.insert(accessChanges).values({
      orgId: s.actor.orgId,
      targetUserId: userId,
      kind: 'invitation_created',
      status: 'applied',
      proposedBy: me,
      appliedAt: now,
      createdAt: now,
    }),
  );
  return issued;
}

/** True when the login ever had a password: an invitation was used, or a recovery cleared one. */
export async function passwordEverSet(tx: Executor, userId: string): Promise<boolean> {
  const [used] = await withOwnerRights(tx, () =>
    tx
      .select({ id: loginInvitations.id })
      .from(loginInvitations)
      .where(and(eq(loginInvitations.userId, userId), isNotNull(loginInvitations.usedAt)))
      .limit(1),
  );
  if (used) return true;
  const [recovered] = await tx
    .select({ id: accessChanges.id })
    .from(accessChanges)
    .where(and(eq(accessChanges.targetUserId, userId), eq(accessChanges.kind, 'recover')))
    .limit(1);
  return Boolean(recovered);
}

export type InvitationState = 'valid' | 'expired' | 'used' | 'cancelled' | 'invalid';

async function findInvitation(db: Executor, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return undefined;
  const [row] = await db
    .select({
      id: loginInvitations.id,
      orgId: loginInvitations.orgId,
      userId: loginInvitations.userId,
      expiresAt: loginInvitations.expiresAt,
      usedAt: loginInvitations.usedAt,
      cancelledAt: loginInvitations.cancelledAt,
      email: users.email,
      name: users.name,
      status: users.status,
      userType: users.userType,
    })
    .from(loginInvitations)
    .innerJoin(users, eq(users.id, loginInvitations.userId))
    .where(eq(loginInvitations.tokenHash, hashInvitationToken(token)));
  return row;
}

function stateOf(
  row: Awaited<ReturnType<typeof findInvitation>>,
  orgId: string,
  now: Date,
): InvitationState {
  if (!row || row.orgId !== orgId || row.userType !== 'staff' || row.status !== 'active')
    return 'invalid';
  if (row.usedAt) return 'used';
  if (row.cancelledAt) return 'cancelled';
  if (row.expiresAt <= now) return 'expired';
  return 'valid';
}

/** What the invitation screen shows before a password is typed (owner connection, no session). */
export async function invitationStatus(
  db: Database,
  orgId: string,
  token: string,
  now: Date = new Date(),
): Promise<{ state: InvitationState; name: string | null; email: string | null }> {
  const row = await findInvitation(db, token);
  const state = stateOf(row, orgId, now);
  return state === 'valid'
    ? { state, name: row!.name, email: row!.email }
    : { state, name: null, email: null };
}

/**
 * Uses an invitation: once, before it lapses, only for a login with no password. Sets the password
 * (hash only), ends every session of the login and audits the use. The person then signs in with
 * their e-mail and the new password, and enrols their second factor before anything else.
 */
export async function acceptInvitation(
  db: Database,
  orgId: string,
  input: { token: string; password: string; request?: RequestMeta; now?: Date },
): Promise<{ email: string }> {
  const now = input.now ?? new Date();
  if (
    input.password.length < defaultAuthPolicy.minPasswordLength ||
    input.password.length > MAX_PASSWORD_LENGTH
  ) {
    throw new ValidationError('errors.access.passwordLength');
  }
  const refusal = (state: InvitationState) =>
    state === 'invalid'
      ? new NotFoundError('errors.access.invitationInvalid')
      : new ConflictError(`errors.access.invitation${state[0]!.toUpperCase()}${state.slice(1)}`);
  // The token first: a wrong one costs no password hashing (which is slow on purpose).
  const seen = stateOf(await findInvitation(db, input.token), orgId, now);
  if (seen !== 'valid') throw refusal(seen);
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    const row = await findInvitation(tx, input.token);
    const state = stateOf(row, orgId, now);
    if (state !== 'valid') {
      throw state === 'invalid'
        ? new NotFoundError('errors.access.invitationInvalid')
        : new ConflictError(`errors.access.invitation${state[0]!.toUpperCase()}${state.slice(1)}`);
    }
    // Claimed by one conditional update: of two uses at once, one wins and the other is refused.
    const [claimed] = await tx
      .update(loginInvitations)
      .set({ usedAt: now })
      .where(
        and(
          eq(loginInvitations.id, row!.id),
          isNull(loginInvitations.usedAt),
          isNull(loginInvitations.cancelledAt),
          gt(loginInvitations.expiresAt, now),
        ),
      )
      .returning({ id: loginInvitations.id });
    if (!claimed) throw new ConflictError('errors.access.invitationUsed');

    const [credential] = await tx
      .select({ id: accounts.id, password: accounts.password })
      .from(accounts)
      .where(and(eq(accounts.userId, row!.userId), eq(accounts.providerId, 'credential')));
    if (credential?.password) throw new ConflictError('errors.access.hasPassword');
    if (credential) {
      await tx
        .update(accounts)
        .set({ password: passwordHash, updatedAt: now })
        .where(eq(accounts.id, credential.id));
    } else {
      await tx.insert(accounts).values({
        orgId,
        userId: row!.userId,
        accountId: row!.userId,
        providerId: 'credential',
        password: passwordHash,
      });
    }
    await endSessions(
      tx,
      {
        kind: 'user',
        orgId,
        userId: row!.userId,
        userType: null,
        active: true,
        grants: [],
      },
      row!.userId,
      'password_set',
    );
    await writeAudit(
      tx,
      {
        kind: 'user',
        orgId,
        userId: row!.userId,
        userType: 'staff',
        active: true,
        grants: [],
        request: input.request,
      },
      {
        action: 'access.invitation_used',
        entityType: 'core.user',
        entityId: row!.userId,
        metadata: { invitationId: row!.id },
      },
    );
    return { email: row!.email };
  });
}

/**
 * The link of an approved recovery, for the second user who approved it and nobody else, once. The
 * proposer never sees it, so no single person can make a usable link for someone else's login.
 */
export async function issueRecoveryLink(
  s: ScopedSession,
  changeId: string,
  options: Omit<IssueOptions, 'accessChangeId'> = {},
): Promise<IssuedInvitation> {
  const me = actorUserId(s.actor);
  const [change] = await s.tx
    .select()
    .from(accessChanges)
    .where(and(eq(accessChanges.id, changeId), eq(accessChanges.orgId, s.actor.orgId)));
  if (!change || change.kind !== 'recover') throw new NotFoundError('errors.access.notFound');
  if (change.decidedBy !== me) throw new AccessDeniedError('errors.access.notTheApprover');
  if (change.status !== 'applied') throw new ConflictError('errors.access.notApplied');
  const now = options.now ?? new Date();
  // Within the life of an invitation of the approval, and only the newest recovery of the login: an
  // old approval cannot be used later to cancel a newer recovery's link and take the sign-in.
  if (
    !change.appliedAt ||
    now.getTime() - change.appliedAt.getTime() > INVITATION_HOURS * 3600_000
  ) {
    throw new ConflictError('errors.access.recoveryLapsed');
  }
  const [newest] = await s.tx
    .select({ id: accessChanges.id })
    .from(accessChanges)
    .where(
      and(
        eq(accessChanges.orgId, s.actor.orgId),
        eq(accessChanges.targetUserId, change.targetUserId),
        eq(accessChanges.kind, 'recover'),
      ),
    )
    .orderBy(desc(accessChanges.createdAt))
    .limit(1);
  if (newest?.id !== change.id) throw new ConflictError('errors.access.recoveryNotNewest');
  // Still someone who may approve an access change, now (not only when they approved it).
  const today = await orgToday(s.tx, s.actor.orgId);
  const eligible = await eligibleApprovers(s.tx, s.actor.orgId, today, [
    change.proposedBy,
    change.targetUserId,
  ]);
  if (!eligible.includes(me)) throw new AccessDeniedError('errors.access.notEligible');
  const already = await withOwnerRights(s.tx, async () => {
    const [row] = await s.tx
      .select({ id: loginInvitations.id })
      .from(loginInvitations)
      .where(eq(loginInvitations.accessChangeId, changeId));
    return Boolean(row);
  });
  if (already) throw new ConflictError('errors.access.linkAlreadyShown');
  const login = await loadLogin(s, change.targetUserId);
  if (login.hasPassword) throw new ConflictError('errors.access.hasPassword');
  // The unique index on access_change_id refuses a second link for the same recovery as well.
  return issueInvitation(s.tx, s.actor, change.targetUserId, {
    ...options,
    accessChangeId: changeId,
  });
}

/** Unused invitations of a login end (a recovery, a disable). Owner rights; audited. */
export async function cancelInvitations(
  tx: Executor,
  actor: Actor,
  userId: string,
  reason: string,
  now: Date = new Date(),
): Promise<number> {
  return withOwnerRights(tx, async () => {
    const rows = await tx
      .update(loginInvitations)
      .set({ cancelledAt: now })
      .where(
        and(
          eq(loginInvitations.userId, userId),
          isNull(loginInvitations.usedAt),
          isNull(loginInvitations.cancelledAt),
        ),
      )
      .returning({ id: loginInvitations.id });
    for (const row of rows) {
      await writeAudit(tx, actor, {
        action: 'access.invitation_cancelled',
        entityType: 'core.user',
        entityId: userId,
        metadata: { invitationId: row.id, reason },
      });
    }
    return rows.length;
  });
}
