import { and, eq, inArray, isNull, sql } from '@solarhr/db/orm';
import {
  accessChanges,
  accounts,
  loginInvitations,
  people,
  users,
  type Executor,
} from '@solarhr/db';
import type { ScopedSession } from '../../access/scope';
import { writeAudit } from '../../audit/audit';
import { DomainError, ValidationError } from '../../errors';
import { PHONE_E164 } from '../auth';
import { provisionEmployeeLogin } from '../provision';
import { issueInvitation, type IssuedInvitation, type IssueOptions } from './invitations';
import { actorUserId, orgToday, requireOrgWide, STARTER_ROLE_KEY, withOwnerRights } from './shared';

/*
 * Logins for people who already exist (imported, or joined before logins existed). A new login holds
 * the employee starter role and nothing more, has no password, and its phone number (from the person
 * record) is unverified, so no phone code can be used on it until the person verifies it themselves.
 */

export type SkipReason = 'notFound' | 'hasLogin' | 'noWorkEmail' | 'notCurrent' | 'emailTaken';

export type CreatedLogin =
  | {
      personId: string;
      status: 'created';
      userId: string;
      /** Present when `invite` was asked for. */
      invitation: IssuedInvitation | null;
    }
  | { personId: string; status: 'skipped'; reason: SkipReason };

const MAX_AT_ONCE = 200;

/**
 * Creates a staff login for each person, one result per person (skipped ones say why). Needs
 * `core.user.manage` org-wide. With `invite`, each new login also gets its one-time invitation.
 * For the data migration's go-live checklist as well as the Access screen.
 */
export async function createLoginsFor(
  s: ScopedSession,
  personIds: readonly string[],
  options: { invite?: boolean } & Omit<IssueOptions, 'accessChangeId'> = {},
): Promise<CreatedLogin[]> {
  requireOrgWide(s.actor, 'core.user.manage');
  const me = actorUserId(s.actor);
  const ids = [...new Set(personIds)];
  if (ids.length === 0 || ids.length > MAX_AT_ONCE)
    throw new ValidationError('errors.access.count');
  const today = await orgToday(s.tx, s.actor.orgId);
  const now = options.now ?? new Date();

  const rows = await s.tx
    .select({
      id: people.id,
      fullName: people.fullName,
      workEmail: people.workEmail,
      phone: people.phone,
      userId: people.userId,
      active: people.active,
      current: sql<boolean>`exists (
        select 1 from employments e
         where e.org_id = ${people.orgId} and e.person_id = ${people.id}
           and (e.end_date is null or e.end_date >= ${today}::date))`,
    })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, ids)));
  const byId = new Map(rows.map((row) => [row.id, row]));

  const results: CreatedLogin[] = [];
  for (const personId of ids) {
    const person = byId.get(personId);
    const skip = (reason: SkipReason) => results.push({ personId, status: 'skipped', reason });
    if (!person) {
      skip('notFound');
      continue;
    }
    if (person.userId) {
      skip('hasLogin');
      continue;
    }
    const email = person.workEmail?.trim().toLowerCase() ?? '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      skip('noWorkEmail');
      continue;
    }
    if (!person.active || !person.current) {
      skip('notCurrent');
      continue;
    }
    try {
      // A savepoint per person: one refusal does not undo the others.
      const created = await s.tx.transaction(async (sp) => {
        const login = await provisionEmployeeLogin(sp, s.actor, {
          name: person.fullName,
          email,
          roleKey: STARTER_ROLE_KEY,
          effectiveFrom: today,
        });
        await withOwnerRights(sp, async () => {
          const phone = person.phone?.trim() ?? '';
          if (PHONE_E164.test(phone)) {
            const [taken] = await sp
              .select({ id: users.id })
              .from(users)
              .where(eq(users.phoneNumber, phone));
            if (!taken) {
              await sp
                .update(users)
                .set({ phoneNumber: phone, phoneNumberVerified: false })
                .where(eq(users.id, login.id));
            }
          }
          await sp
            .update(people)
            .set({ userId: login.id, updatedBy: me, updatedAt: now })
            .where(eq(people.id, personId));
          await sp.insert(accessChanges).values({
            orgId: s.actor.orgId,
            targetUserId: login.id,
            kind: 'login_created',
            status: 'applied',
            proposedBy: me,
            appliedAt: now,
            createdAt: now,
          });
          await writeAudit(sp, s.actor, {
            action: 'access.login_created',
            entityType: 'core.user',
            entityId: login.id,
            metadata: { personId, role: STARTER_ROLE_KEY },
          });
        });
        const invitation = options.invite
          ? await issueInvitation(sp, s.actor, login.id, options)
          : null;
        return { userId: login.id, invitation };
      });
      results.push({ personId, status: 'created', ...created });
    } catch (error) {
      if (error instanceof DomainError && error.code === 'errors.core.user.exists') {
        skip('emailTaken');
        continue;
      }
      throw error;
    }
  }
  return results;
}

export type LoginStateValue = 'none' | 'invited' | 'notInvited' | 'active' | 'disabled';

export interface LoginState {
  personId: string;
  userId: string | null;
  state: LoginStateValue;
  hasPassword: boolean;
  twoFactor: boolean;
  lastSignInAt: Date | null;
  invitationExpiresAt: Date | null;
}

/**
 * Where each person's login stands: no login; a login waiting for its first password (with or without
 * an open invitation); active; or disabled. Needs `core.user.manage` or `core.role.manage` org-wide.
 */
export async function loginState(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<LoginState[]> {
  requireOrgWide(s.actor, 'core.user.manage', 'core.role.manage');
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return [];
  const rows = await s.tx
    .select({
      personId: people.id,
      userId: users.id,
      status: users.status,
      twoFactor: users.twoFactorEnabled,
      lastSignInAt: sql<Date | null>`(select max(a.occurred_at) from audit_log a
        where a.org_id = ${users.orgId} and a.action = 'auth.sign_in'
          and a.entity_type = 'core.user' and a.entity_id = ${users.id}::text)`,
    })
    .from(people)
    .leftJoin(users, eq(users.id, people.userId))
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, ids)));
  const userIds = rows.flatMap((row) => (row.userId ? [row.userId] : []));
  const secrets = await loginSecrets(s.tx, userIds);
  return rows.map((row) => {
    const secret = row.userId ? secrets.get(row.userId) : undefined;
    const hasPassword = secret?.hasPassword ?? false;
    const state: LoginStateValue = !row.userId
      ? 'none'
      : row.status === 'disabled'
        ? 'disabled'
        : hasPassword
          ? 'active'
          : secret?.invitationExpiresAt
            ? 'invited'
            : 'notInvited';
    return {
      personId: row.personId,
      userId: row.userId,
      state,
      hasPassword,
      twoFactor: row.twoFactor ?? false,
      lastSignInAt: row.lastSignInAt ? new Date(row.lastSignInAt) : null,
      invitationExpiresAt: secret?.invitationExpiresAt ?? null,
    };
  });
}

/** Whether each login has a password and its open invitation's expiry (owner rights). */
export async function loginSecrets(
  tx: Executor,
  userIds: readonly string[],
): Promise<Map<string, { hasPassword: boolean; invitationExpiresAt: Date | null }>> {
  const result = new Map<string, { hasPassword: boolean; invitationExpiresAt: Date | null }>();
  if (userIds.length === 0) return result;
  return withOwnerRights(tx, async () => {
    const withPassword = await tx
      .select({ userId: accounts.userId })
      .from(accounts)
      .where(
        and(
          inArray(accounts.userId, [...userIds]),
          eq(accounts.providerId, 'credential'),
          sql`${accounts.password} is not null`,
        ),
      );
    const open = await tx
      .select({ userId: loginInvitations.userId, expiresAt: loginInvitations.expiresAt })
      .from(loginInvitations)
      .where(
        and(
          inArray(loginInvitations.userId, [...userIds]),
          isNull(loginInvitations.usedAt),
          isNull(loginInvitations.cancelledAt),
          sql`${loginInvitations.expiresAt} > now()`,
        ),
      );
    const passwords = new Set(withPassword.map((row) => row.userId));
    for (const id of userIds) {
      const invitation = open.find((row) => row.userId === id);
      result.set(id, {
        hasPassword: passwords.has(id),
        invitationExpiresAt: invitation?.expiresAt ?? null,
      });
    }
    return result;
  });
}
