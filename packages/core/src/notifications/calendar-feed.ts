import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, notExists, or, sql } from '@solarhr/db/orm';
import {
  accessChanges,
  auditLog,
  calendarFeeds,
  calendarFeedSettings,
  employments,
  orgs,
  people,
  users,
  type Executor,
} from '@solarhr/db';
import { businessDate, grantsFor, type Actor } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import { writeAudit } from '../audit/audit';
import { AccessDeniedError, ConflictError } from '../errors';
import { defineNotificationEvent } from './events';
import { notify } from './service';

/*
 * The secret address of a person's calendar subscription (INT-03). The address works without
 * signing in, so the token in it is 256 random bits, only its hash is stored, and every turning on,
 * renewing and ending is audited.
 *
 * The company offers these addresses only when an administrator has turned them on
 * (`setCalendarAddressesOffered`, off by default). While off there is no address to make, none
 * opens, and turning it off ends every one. What goes into a calendar is gathered elsewhere and
 * does not depend on this.
 *
 * Whatever ends a person's other sessions ends their feed: a lost phone that subscribes to the
 * calendar, or somebody who got into the account and made an address, is cut off by the same act.
 * Each such place calls `endCalendarFeed`. Behind it, a disabled login's feed is ended by a database
 * trigger, a change to access applied after the address was made stops it, and each request checks
 * the person again. Turning a feed on tells the person, so one made by somebody else is seen.
 */

export const CALENDAR_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const hashCalendarToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

export const calendarFeedIssued = defineNotificationEvent({
  key: 'core.calendar.feed_issued',
  variables: [],
  defaultChannels: ['in_app'],
  mandatory: true,
  english: {
    title: 'A calendar address was created for your account',
    body: 'If you did not make it, open your Security page, turn the calendar feed off and tell an administrator.',
  },
});

/** What ended an address. */
export type FeedEndedBy =
  | 'disable'
  | 'recover'
  | 'end_sessions'
  | 'reset_two_factor'
  | 'change_phone'
  | 'change_email'
  | 'role_remove'
  | 'password_reset'
  | 'password_set'
  | 'other_devices'
  | 'exit'
  | 'switched_off';

/** The mark the database trigger leaves; the code that disabled the login then records the cause. */
const BY_TRIGGER = 'login_disabled';

/** Changes to access that end a person's sessions, and so stop an address made before them. */
const STOPPING_CHANGES = [
  'disable',
  'recover',
  'end_sessions',
  'reset_two_factor',
  'change_phone',
  'change_email',
  'role_remove',
] as const;

/** The permission of the switch: the narrower one for settings that decide who can read what. */
export const CALENDAR_ADDRESSES_PERMISSION = 'core.org.manage';

/** Whether the company offers calendar addresses. */
export async function calendarAddressesOffered(s: ScopedSession): Promise<boolean> {
  const [row] = await s.tx
    .select({ offered: calendarFeedSettings.offered })
    .from(calendarFeedSettings)
    .where(eq(calendarFeedSettings.orgId, s.actor.orgId));
  return row?.offered ?? false;
}

/**
 * Refuses unless the company offers addresses. The row is held in share so that a switch-off
 * running now waits for this transaction, and then ends what it made.
 */
async function requireOffered(s: ScopedSession): Promise<void> {
  const [row] = await s.tx
    .select({ offered: calendarFeedSettings.offered })
    .from(calendarFeedSettings)
    .where(eq(calendarFeedSettings.orgId, s.actor.orgId))
    .for('share');
  if (!row?.offered) throw new ConflictError('errors.calendar.notOffered');
}

/**
 * Turns calendar addresses on or off for the company. Either way every address that is still live
 * ends: switching off stops them at once, and switching on again brings none back. Audited: the
 * switch, and each address it ended.
 */
export async function setCalendarAddressesOffered(
  s: ScopedSession,
  offered: boolean,
): Promise<void> {
  const administers = grantsFor(s.actor, CALENDAR_ADDRESSES_PERMISSION).some(
    (grant) => grant.scopeType === 'all',
  );
  if (!administers || !s.actor.userId) throw new AccessDeniedError();
  const before = await calendarAddressesOffered(s);
  if (before === offered) return;
  const changed = { offered, changedBy: s.actor.userId, changedAt: new Date() };
  await s.tx
    .insert(calendarFeedSettings)
    .values({ orgId: s.actor.orgId, ...changed })
    .onConflictDoUpdate({ target: calendarFeedSettings.orgId, set: changed });
  const ended = await s.tx
    .update(calendarFeeds)
    .set({ endedAt: sql`now()`, endedBy: 'switched_off', updatedAt: sql`now()` })
    .where(and(eq(calendarFeeds.orgId, s.actor.orgId), isNull(calendarFeeds.endedAt)))
    .returning({ id: calendarFeeds.id, userId: calendarFeeds.userId });
  await s.audit({
    action: 'calendar.addresses.offered',
    entityType: 'core.org',
    entityId: s.actor.orgId,
    before: { offered: before },
    after: { offered },
  });
  for (const feed of ended) {
    await s.audit({
      action: 'calendar.feed.off',
      entityType: 'core.user',
      entityId: feed.userId,
      metadata: { feedId: feed.id, by: 'switched_off' },
    });
  }
}

function requireStaffUser(s: ScopedSession): string {
  if (!s.actor.userId || s.actor.userType !== 'staff') throw new AccessDeniedError();
  return s.actor.userId;
}

const mine = (s: ScopedSession, userId: string) =>
  and(eq(calendarFeeds.orgId, s.actor.orgId), eq(calendarFeeds.userId, userId));

/**
 * Ends a person's address because their other sessions were ended, on the caller's transaction,
 * and records it. Nothing happens, and nothing is recorded, when they had no address.
 */
export async function endCalendarFeed(
  tx: Executor,
  actor: Actor,
  userId: string,
  by: FeedEndedBy,
): Promise<void> {
  const [row] = await tx
    .update(calendarFeeds)
    .set({ endedAt: sql`now()`, endedBy: by, updatedAt: sql`now()` })
    .where(
      and(
        eq(calendarFeeds.orgId, actor.orgId),
        eq(calendarFeeds.userId, userId),
        or(isNull(calendarFeeds.endedAt), eq(calendarFeeds.endedBy, BY_TRIGGER)),
      ),
    )
    .returning({ id: calendarFeeds.id });
  if (!row) return;
  await writeAudit(tx, actor, {
    action: 'calendar.feed.off',
    entityType: 'core.user',
    entityId: userId,
    metadata: { feedId: row.id, by },
  });
}

const stoppedByChange = (db: Executor) =>
  db
    .select({ kind: accessChanges.kind, at: accessChanges.appliedAt })
    .from(accessChanges)
    .where(
      and(
        eq(accessChanges.orgId, calendarFeeds.orgId),
        eq(accessChanges.targetUserId, calendarFeeds.userId),
        inArray(accessChanges.kind, [...STOPPING_CHANGES]),
        eq(accessChanges.status, 'applied'),
        gt(accessChanges.appliedAt, calendarFeeds.issuedAt),
      ),
    );

/**
 * The sign-in records that mean a person's other sessions were ended by their own act. Each ends
 * the feed itself; these refuse an older address even if that step failed.
 */
const SIGNED_OUT = ['auth.password_reset', 'auth.sessions_revoked'];

const signedOutSince = (db: Executor) =>
  db
    .select({ at: auditLog.occurredAt })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, calendarFeeds.orgId),
        eq(auditLog.entityType, 'core.user'),
        eq(auditLog.entityId, sql`${calendarFeeds.userId}::text`),
        inArray(auditLog.action, SIGNED_OUT),
        // Both times come from the database: the app's clock may differ from it.
        gt(auditLog.occurredAt, calendarFeeds.issuedDbAt),
      ),
    );

/**
 * The day a person's last employment ended, when every one of them has; null while they are still
 * employed, or have no record as a person. An exit ends their feed whether or not anything asked
 * for it since.
 */
export async function leftOn(
  s: ScopedSession,
  userId: string,
  now: Date = new Date(),
): Promise<string | null> {
  const [person] = await s.tx
    .select({ id: people.id, active: people.active })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, userId)));
  if (!person) return null;
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  const today = businessDate(org!.timezone, now);
  if (!person.active) return today;
  const spells = await s.tx
    .select({ end: employments.endDate })
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.personId, person.id)));
  if (!spells.length || spells.some((e) => e.end === null || e.end >= today)) return null;
  return spells
    .map((e) => e.end!)
    .sort()
    .at(-1)!;
}

/**
 * Whether the signed-in person's feed is on, and since when its address has been the same. One
 * that was ended is not on, and the answer says when and by what.
 */
export async function calendarFeedStatus(
  s: ScopedSession,
): Promise<{ issuedAt: Date | null; ended: { at: Date; by: FeedEndedBy } | null }> {
  const userId = requireStaffUser(s);
  await requireOffered(s);
  const [row] = await s.tx.select().from(calendarFeeds).where(mine(s, userId));
  if (!row) return { issuedAt: null, ended: null };
  if (row.endedAt) {
    const by = row.endedBy === BY_TRIGGER ? 'disable' : (row.endedBy as FeedEndedBy);
    return { issuedAt: null, ended: { at: row.endedAt, by } };
  }
  const gone = await leftOn(s, userId);
  if (gone) {
    await endCalendarFeed(s.tx, s.actor, userId, 'exit');
    return { issuedAt: null, ended: { at: new Date(`${gone}T00:00:00Z`), by: 'exit' } };
  }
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
  if (stopped) {
    return { issuedAt: null, ended: { at: stopped.at!, by: stopped.kind as FeedEndedBy } };
  }
  const [signedOut] = await s.tx
    .select({ at: auditLog.occurredAt, metadata: auditLog.metadata })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, s.actor.orgId),
        eq(auditLog.entityType, 'core.user'),
        eq(auditLog.entityId, userId),
        inArray(auditLog.action, SIGNED_OUT),
        gt(
          auditLog.occurredAt,
          sql`(select ${calendarFeeds.issuedDbAt} from ${calendarFeeds} where ${mine(s, userId)})`,
        ),
      ),
    )
    .orderBy(asc(auditLog.occurredAt))
    .limit(1);
  if (!signedOut) return { issuedAt: row.issuedAt, ended: null };
  // A reset's entry names no cause: it is one.
  const by = (signedOut.metadata as { by?: FeedEndedBy } | null)?.by ?? 'password_reset';
  return { issuedAt: null, ended: { at: signedOut.at, by } };
}

/**
 * Turns the feed on, or makes a new address for one already on: the old one stops at once. The
 * token is returned here and never again. The person is told in the app.
 */
export async function issueCalendarFeed(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ token: string }> {
  const userId = requireStaffUser(s);
  await requireOffered(s);
  const token = randomBytes(32).toString('base64url');
  const issuedAt = options.now ?? new Date();
  const tokenHash = hashCalendarToken(token);
  const [before] = await s.tx.select().from(calendarFeeds).where(mine(s, userId)).for('update');
  const [row] = await s.tx
    .insert(calendarFeeds)
    .values({ orgId: s.actor.orgId, userId, tokenHash, issuedAt })
    .onConflictDoUpdate({
      target: [calendarFeeds.orgId, calendarFeeds.userId],
      set: {
        tokenHash,
        issuedAt,
        issuedDbAt: sql`clock_timestamp()`,
        endedAt: null,
        endedBy: null,
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: calendarFeeds.id });
  await s.audit({
    action: before && !before.endedAt ? 'calendar.feed.renew' : 'calendar.feed.on',
    entityType: 'core.user',
    entityId: userId,
    metadata: { feedId: row!.id },
  });
  await notify(s, {
    event: calendarFeedIssued,
    recipients: [userId],
    vars: {},
    link: { path: '/staff/account/security' },
  });
  return { token };
}

export async function turnOffCalendarFeed(s: ScopedSession): Promise<void> {
  const userId = requireStaffUser(s);
  await requireOffered(s);
  const [row] = await s.tx
    .delete(calendarFeeds)
    .where(mine(s, userId))
    .returning({ id: calendarFeeds.id });
  if (!row) return;
  await s.audit({
    action: 'calendar.feed.off',
    entityType: 'core.user',
    entityId: userId,
    metadata: { feedId: row.id, by: 'self' },
  });
}

/**
 * Whose feed a token opens: null unless the company offers addresses, the token is current and
 * the login is an active staff login. One indexed read on the owner connection; an unknown token writes nothing.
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
    // Switched off answers exactly as an unknown address does.
    .innerJoin(
      calendarFeedSettings,
      and(
        eq(calendarFeedSettings.orgId, calendarFeeds.orgId),
        eq(calendarFeedSettings.offered, true),
      ),
    )
    .where(
      and(
        eq(calendarFeeds.tokenHash, hashCalendarToken(token)),
        isNull(calendarFeeds.endedAt),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
        notExists(stoppedByChange(db)),
        notExists(signedOutSince(db)),
      ),
    );
  return row ?? null;
}
