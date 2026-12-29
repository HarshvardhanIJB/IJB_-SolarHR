import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gt, inArray, notExists, sql } from '@solarhr/db/orm';
import { accessChanges, calendarFeeds, users, type Executor } from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError } from '../errors';

/*
 * The secret address of a person's calendar subscription (INT-03). The address works without
 * signing in, so the token in it is 256 random bits, only its hash is stored, and every turning on,
 * renewing and turning off is audited. A login that is disabled loses its feed in the database (a
 * trigger deletes the row), a recovery or a "sign out everywhere" after the address was made stops
 * it too, and the request checks the person again each time.
 */

export const CALENDAR_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const hashCalendarToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

function requireStaffUser(s: ScopedSession): string {
  if (!s.actor.userId || s.actor.userType !== 'staff') throw new AccessDeniedError();
  return s.actor.userId;
}

const mine = (s: ScopedSession, userId: string) =>
  and(eq(calendarFeeds.orgId, s.actor.orgId), eq(calendarFeeds.userId, userId));

/** Changes to a login that stop an address made before them: somebody may have had the account. */
const STOPPING_CHANGES = ['disable', 'recover', 'end_sessions'] as const;

const notStopped = (db: Executor) =>
  notExists(
    db
      .select({ id: accessChanges.id })
      .from(accessChanges)
      .where(
        and(
          eq(accessChanges.orgId, calendarFeeds.orgId),
          eq(accessChanges.targetUserId, calendarFeeds.userId),
          inArray(accessChanges.kind, [...STOPPING_CHANGES]),
          eq(accessChanges.status, 'applied'),
          gt(accessChanges.appliedAt, calendarFeeds.issuedAt),
        ),
      ),
  );

/** Why a change to the login stopped an address. */
export type FeedEndedBy = 'recover' | 'end_sessions' | 'disable';

/**
 * Whether the signed-in person's feed is on, and since when its address has been the same. An
 * address that a change to the login has stopped is not on, and the answer says when and why.
 */
export async function calendarFeedStatus(
  s: ScopedSession,
): Promise<{ issuedAt: Date | null; ended: { at: Date; by: FeedEndedBy } | null }> {
  const userId = requireStaffUser(s);
  const [row] = await s.tx
    .select({ issuedAt: calendarFeeds.issuedAt })
    .from(calendarFeeds)
    .where(mine(s, userId));
  if (!row) return { issuedAt: null, ended: null };
  const [stopped] = await s.tx
    .select({ kind: accessChanges.kind, at: accessChanges.appliedAt })
    .from(accessChanges)
    .where(
      and(
        eq(accessChanges.orgId, s.actor.orgId),
        eq(accessChanges.targetUserId, userId),
        inArray(accessChanges.kind, [...STOPPING_CHANGES]),
        eq(accessChanges.status, 'applied'),
        gt(accessChanges.appliedAt, row.issuedAt),
      ),
    )
    .orderBy(asc(accessChanges.appliedAt))
    .limit(1);
  return stopped
    ? { issuedAt: null, ended: { at: stopped.at!, by: stopped.kind as FeedEndedBy } }
    : { issuedAt: row.issuedAt, ended: null };
}

/**
 * Turns the feed on, or makes a new address for one already on: the old one stops at once. The
 * token is returned here and never again.
 */
export async function issueCalendarFeed(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ token: string }> {
  const userId = requireStaffUser(s);
  const token = randomBytes(32).toString('base64url');
  const issuedAt = options.now ?? new Date();
  const tokenHash = hashCalendarToken(token);
  const [before] = await s.tx.select().from(calendarFeeds).where(mine(s, userId)).for('update');
  const [row] = await s.tx
    .insert(calendarFeeds)
    .values({ orgId: s.actor.orgId, userId, tokenHash, issuedAt })
    .onConflictDoUpdate({
      target: [calendarFeeds.orgId, calendarFeeds.userId],
      set: { tokenHash, issuedAt, updatedAt: sql`now()` },
    })
    .returning({ id: calendarFeeds.id });
  await s.audit({
    action: before ? 'calendar.feed.renew' : 'calendar.feed.on',
    entityType: 'core.user',
    entityId: userId,
    metadata: { feedId: row!.id },
  });
  return { token };
}

export async function turnOffCalendarFeed(s: ScopedSession): Promise<void> {
  const userId = requireStaffUser(s);
  const [row] = await s.tx
    .delete(calendarFeeds)
    .where(mine(s, userId))
    .returning({ id: calendarFeeds.id });
  if (!row) return;
  await s.audit({
    action: 'calendar.feed.off',
    entityType: 'core.user',
    entityId: userId,
    metadata: { feedId: row.id },
  });
}

/**
 * Whose feed a token opens: null unless the token is current and the login is an active staff
 * login. A trusted read on the owner connection, like loading an actor.
 */
export async function findCalendarFeed(
  db: Executor,
  token: string,
): Promise<{ orgId: string; userId: string } | null> {
  if (!CALENDAR_TOKEN.test(token)) return null;
  const [row] = await db
    .select({ orgId: calendarFeeds.orgId, userId: calendarFeeds.userId })
    .from(calendarFeeds)
    .innerJoin(users, and(eq(users.id, calendarFeeds.userId), eq(users.orgId, calendarFeeds.orgId)))
    .where(
      and(
        eq(calendarFeeds.tokenHash, hashCalendarToken(token)),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
        notStopped(db),
      ),
    );
  return row ?? null;
}
