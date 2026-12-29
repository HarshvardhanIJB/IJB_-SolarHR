import { and, eq, sql } from '@solarhr/db/orm';
import { accounts, orgs, sessions, users, type Executor } from '@solarhr/db';
import { businessDate, grantsFor, type Actor } from '../../access/actor';
import { permissionMatches } from '../../access/permissions';
import { endCalendarFeed, type FeedEndedBy } from '../../notifications/calendar-feed';
import type { ScopedSession } from '../../access/scope';
import { AccessDeniedError, NotFoundError } from '../../errors';

/*
 * Pieces every access-administration service shares: who may act, the owner's rights for the auth
 * tables the application role cannot touch, and the facts about a login (guarded, enrolled, …).
 */

/** The role a new login gets, and the only one it may hold before its owner has set up their sign-in. */
export const STARTER_ROLE_KEY = 'employee';
export const ADMIN_ROLE_KEY = 'admin';
/** Holders of this role may approve an access change, as holders of `core.role.manage` may. */
export const DIRECTOR_ROLE_KEY = 'director';

/**
 * Permissions that make a role sensitive: whoever holds one can manage users, roles, organisation
 * settings or approval workflows, or reveal a masked value. The director role is sensitive too (its
 * holders approve access changes). The database functions `access_pattern_is_sensitive` and
 * `access_user_is_guarded` (migration 0044) apply the same rule.
 */
export const SENSITIVE_PERMISSIONS = [
  'core.user.manage',
  'core.role.manage',
  'core.org.manage',
  'approvals.workflow.manage',
] as const;

/** True when a grant pattern (`*`, `core.*`, a key) makes a role sensitive. */
export function isSensitivePattern(pattern: string): boolean {
  if (pattern.startsWith('sensitive.')) return true;
  return [...SENSITIVE_PERMISSIONS, 'sensitive.salary.reveal'].some((key) =>
    permissionMatches(pattern, key),
  );
}

/** Throws unless the actor holds one of the permissions org-wide (access is never limited to a part). */
export function requireOrgWide(actor: Actor, ...permissions: string[]): void {
  const ok = permissions.some((permission) =>
    grantsFor(actor, permission).some((grant) => grant.scopeType === 'all'),
  );
  if (!ok || actor.userId === null) throw new AccessDeniedError();
}

/** The actor's user id; system actors never administer access. */
export function actorUserId(actor: Actor): string {
  if (!actor.userId) throw new AccessDeniedError();
  return actor.userId;
}

/**
 * Runs `work` with the table owner's rights on the caller's transaction (the application role may not
 * write logins, sessions, second factors, invitations or access changes), and puts the application
 * role back on every path. On a transaction that already has the owner's rights it just runs `work`.
 */
export async function withOwnerRights<R>(tx: Executor, work: () => Promise<R>): Promise<R> {
  // Already the owner (the invitation screen, seed, a job): nothing to switch, and nothing to put back.
  const current = await tx.execute<{ role: string }>(sql`select current_user as role`);
  if (current.rows[0]?.role !== 'solarhr_app') return work();
  await tx.execute(sql`reset role`);
  try {
    return await work();
  } finally {
    await tx.execute(sql`set local role solarhr_app`).catch(() => undefined);
  }
}

/** Names the approved change the `users` trigger checks for the rest of `work`. */
export async function underChange<R>(
  tx: Executor,
  changeId: string,
  work: () => Promise<R>,
): Promise<R> {
  await tx.execute(sql`select set_config('solarhr.access_change', ${changeId}, true)`);
  try {
    return await work();
  } finally {
    await tx
      .execute(sql`select set_config('solarhr.access_change', '', true)`)
      .catch(() => undefined);
  }
}

export async function orgToday(tx: Executor, orgId: string): Promise<string> {
  const [org] = await tx.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata');
}

export function previousDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export interface LoginFacts {
  id: string;
  name: string;
  email: string;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  status: 'active' | 'disabled';
  userType: 'staff' | 'candidate';
  twoFactorEnabled: boolean;
  hasPassword: boolean;
  /** Holds a sensitive role, or a module guards the login: changes need a second user. */
  guarded: boolean;
}

/** The facts about one staff login of the actor's organisation. NotFound for anyone else. */
export async function loadLogin(s: ScopedSession, userId: string): Promise<LoginFacts> {
  const [user] = await s.tx
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      phoneNumber: users.phoneNumber,
      phoneNumberVerified: users.phoneNumberVerified,
      status: users.status,
      userType: users.userType,
      twoFactorEnabled: users.twoFactorEnabled,
    })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.orgId, s.actor.orgId)));
  if (!user || user.userType !== 'staff') throw new NotFoundError('errors.access.notFound');
  const hasPassword = await withOwnerRights(s.tx, async () => {
    const [account] = await s.tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(
        and(
          eq(accounts.userId, userId),
          eq(accounts.providerId, 'credential'),
          sql`${accounts.password} is not null`,
        ),
      )
      .limit(1);
    return Boolean(account);
  });
  return { ...user, hasPassword, guarded: await isGuarded(s.tx, s.actor.orgId, userId) };
}

/** The database's own answer (migration 0044), so the service and the trigger never disagree. */
export async function isGuarded(tx: Executor, orgId: string, userId: string): Promise<boolean> {
  const result = await tx.execute<{ guarded: boolean }>(
    sql`select access_user_is_guarded(${orgId}::uuid, ${userId}::uuid) as guarded`,
  );
  return result.rows[0]?.guarded === true;
}

/** Ends every session of a login at once (owner rights: sessions are closed to the application). */
export async function endSessions(
  tx: Executor,
  actor: Actor,
  userId: string,
  by: FeedEndedBy,
): Promise<number> {
  return withOwnerRights(tx, async () => {
    // What ends a person's sessions ends their calendar address with them.
    await endCalendarFeed(tx, actor, userId, by);
    const ended = await tx
      .delete(sessions)
      .where(eq(sessions.userId, userId))
      .returning({ id: sessions.id });
    return ended.length;
  });
}

/**
 * Who may approve a change to someone's access: active staff holding `core.role.manage` or the
 * director role, both org-wide (access is the whole organisation's), other than the people named in `exclude` (the proposer and the person concerned).
 */
export async function eligibleApprovers(
  tx: Executor,
  orgId: string,
  onDate: string,
  exclude: readonly (string | null | undefined)[],
): Promise<string[]> {
  const result = await tx.execute<{ user_id: string }>(sql`
    select distinct ra.user_id
      from role_assignments ra
      join roles r on r.id = ra.role_id and r.org_id = ra.org_id
      join users u on u.id = ra.user_id and u.org_id = ra.org_id
      left join role_permissions rp on rp.role_id = r.id
     where ra.org_id = ${orgId}
       and u.status = 'active' and u.user_type = 'staff'
       and ra.effective_from <= ${onDate}::date
       and (ra.effective_to is null or ra.effective_to >= ${onDate}::date)
       and ra.scope_type = 'all'
       and (r.key = ${DIRECTOR_ROLE_KEY}
         or (rp.scope_limit is null
             and rp.permission in ('*', 'core.*', 'core.role.*', 'core.role.manage')))
     order by ra.user_id`);
  const skip = new Set(exclude.filter((id): id is string => Boolean(id)));
  return result.rows.map((row) => row.user_id).filter((id) => !skip.has(id));
}
