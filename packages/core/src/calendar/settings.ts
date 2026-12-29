import { and, asc, count, desc, eq, isNotNull, ne, sql } from '@solarhr/db/orm';
import { calendarSyncItems, calendarSyncPeople, calendarSyncSettings, users } from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { requireOrgWide, withOwnerRights } from '../auth/admin/shared';
import { consumeRateLimit } from '../auth/rate-limit';
import { AccessDeniedError, ConflictError } from '../errors';
import { notificationPermissions } from '../notifications/service';
import type { CalendarSetup } from './config';
import { calendarPauseInForce, clearCalendarProblems } from './sync';

/*
 * The switches for writing to Microsoft 365 calendars, each person's own and the company's. The
 * company's are changed only with `core.org.manage`, organisation-wide; the screen, the check and
 * trying again are for the people who look after message delivery. They see counts and whose
 * mailbox could not be used, never anybody's entries.
 */

export const calendarSyncPermission = notificationPermissions['notifications.template.manage'];
/** The company's switches decide who can see what: the narrower settings permission. */
export const calendarSwitchPermission = 'core.org.manage';

const manage = (s: ScopedSession) => requireOrgWide(s.actor, calendarSyncPermission);

const CHECKS_PER_HOUR = 5;
/** Shown for an entry nothing has been tried for. */
export const NOT_TRIED = 'Not sent yet.';
export const PERSON_HELD = 'Waiting: the person’s mailbox could not be used.';

const ofOrg = (s: ScopedSession) => eq(calendarSyncSettings.orgId, s.actor.orgId);

async function settingsRow(s: ScopedSession) {
  const [row] = await s.tx.select().from(calendarSyncSettings).where(ofOrg(s));
  return row;
}

/** What the administrator's screen shows. */
export async function calendarSyncOverview(s: ScopedSession, now: Date = new Date()) {
  manage(s);
  const row = await settingsRow(s);
  const items = and(
    eq(calendarSyncItems.orgId, s.actor.orgId),
    ne(calendarSyncItems.kind, 'check'),
  );
  const reason = sql<string>`case
    when ${calendarSyncItems.state} = 'pending' and ${calendarSyncItems.wanted} is not null
      and ${calendarSyncPeople.problem} is not null
      then ${PERSON_HELD}
    else coalesce(${calendarSyncItems.lastError}, ${NOT_TRIED}) end`;
  const groups = await s.tx
    .select({ state: calendarSyncItems.state, reason, count: count() })
    .from(calendarSyncItems)
    .leftJoin(
      calendarSyncPeople,
      and(
        eq(calendarSyncPeople.orgId, calendarSyncItems.orgId),
        eq(calendarSyncPeople.userId, calendarSyncItems.userId),
      ),
    )
    .where(items)
    .groupBy(calendarSyncItems.state, sql`2`);
  const of = (state: string) =>
    groups
      .filter((g) => g.state === state)
      .map((g) => ({ reason: g.reason, count: g.count }))
      .sort((a, b) => b.count - a.count);
  const troubled = await s.tx
    .select({
      userId: calendarSyncPeople.userId,
      name: users.name,
      problem: calendarSyncPeople.problem,
      detail: calendarSyncPeople.problemDetail,
    })
    .from(calendarSyncPeople)
    .innerJoin(users, eq(users.id, calendarSyncPeople.userId))
    .where(and(eq(calendarSyncPeople.orgId, s.actor.orgId), isNotNull(calendarSyncPeople.problem)))
    .orderBy(asc(users.name));
  // Anybody else with an entry that was not accepted, with what was answered: never the entry.
  const refused = await s.tx
    .select({
      userId: calendarSyncItems.userId,
      name: users.name,
      detail: calendarSyncItems.lastError,
    })
    .from(calendarSyncItems)
    .innerJoin(users, eq(users.id, calendarSyncItems.userId))
    .where(and(items, eq(calendarSyncItems.state, 'failed')))
    .orderBy(desc(calendarSyncItems.updatedAt));
  const persons = new Map<
    string,
    { userId: string; name: string; problem: 'mailbox' | 'denied' | 'failed'; detail: string }
  >();
  for (const p of troubled) {
    persons.set(p.userId, {
      userId: p.userId,
      name: p.name,
      problem: p.problem as 'mailbox' | 'denied',
      detail: p.detail ?? '',
    });
  }
  for (const p of refused) {
    if (!persons.has(p.userId)) {
      persons.set(p.userId, { ...p, problem: 'failed', detail: p.detail ?? '' });
    }
  }
  return {
    enabled: row?.enabled ?? false,
    holidays: row?.holidays ?? false,
    paused:
      row && calendarPauseInForce(row, now)
        ? { since: row.pausedAt!, reason: row.reason ?? '' }
        : null,
    check: {
      waiting: Boolean(
        row?.checkRequestedAt && (!row.checkedAt || row.checkedAt < row.checkRequestedAt),
      ),
      at: row?.checkedAt ?? null,
      error: row?.checkError ?? null,
    },
    written: groups.filter((g) => g.state === 'written').reduce((sum, g) => sum + g.count, 0),
    waiting: of('pending'),
    failed: of('failed'),
    people: [...persons.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export async function saveCalendarSyncSettings(
  s: ScopedSession,
  input: { enabled: boolean; holidays: boolean },
): Promise<void> {
  requireOrgWide(s.actor, calendarSwitchPermission);
  const before = await settingsRow(s);
  const values = { ...input, updatedBy: s.actor.userId };
  await s.tx
    .insert(calendarSyncSettings)
    .values({ orgId: s.actor.orgId, ...values })
    .onConflictDoUpdate({
      target: calendarSyncSettings.orgId,
      set: { ...values, updatedAt: new Date() },
    });
  await s.audit({
    action: 'calendar.sync.settings',
    entityType: 'core.org',
    entityId: s.actor.orgId,
    before: { enabled: before?.enabled ?? false, holidays: before?.holidays ?? false },
    after: { enabled: input.enabled, holidays: input.holidays },
  });
}

/**
 * Asks the worker to check the signed-in administrator's own mailbox. It takes no person: nobody
 * else's mailbox can be named.
 */
export async function requestCalendarCheck(
  s: ScopedSession,
  setup: CalendarSetup,
  now: Date = new Date(),
): Promise<void> {
  manage(s);
  if (setup === 'not_set_up') throw new ConflictError('errors.calendar.notSetUp');
  // The counter table is closed to the application's database role.
  const limit = await withOwnerRights(s.tx, () =>
    consumeRateLimit(s.tx, s.actor.orgId, `calendar-check:${s.actor.userId}`, {
      window: 3600,
      max: CHECKS_PER_HOUR,
    }),
  );
  if (!limit.allowed) throw new ConflictError('errors.calendar.checkLimit');
  const values = { checkRequestedAt: now, checkRequestedBy: s.actor.userId };
  await s.tx
    .insert(calendarSyncSettings)
    .values({ orgId: s.actor.orgId, ...values })
    .onConflictDoUpdate({
      target: calendarSyncSettings.orgId,
      set: { ...values, updatedAt: now },
    });
  await s.audit({
    action: 'calendar.sync.check',
    entityType: 'core.org',
    entityId: s.actor.orgId,
  });
}

/** Tries again what was refused: the mailboxes may have been made or let in since. */
export async function retryCalendarEntries(s: ScopedSession): Promise<void> {
  manage(s);
  await clearCalendarProblems(s, {});
  await s.tx
    .update(calendarSyncItems)
    .set({ state: 'pending', attempts: 0, lastError: null, nextAttemptAt: null })
    .where(and(eq(calendarSyncItems.orgId, s.actor.orgId), eq(calendarSyncItems.state, 'failed')));
  await s.audit({
    action: 'calendar.sync.retry',
    entityType: 'core.org',
    entityId: s.actor.orgId,
  });
}

function ownUser(s: ScopedSession): string {
  if (!s.actor.userId || s.actor.userType !== 'staff') throw new AccessDeniedError();
  return s.actor.userId;
}

const mine = (s: ScopedSession, userId: string) =>
  and(eq(calendarSyncPeople.orgId, s.actor.orgId), eq(calendarSyncPeople.userId, userId));

/** The signed-in person's own switch, and whether there is one to show. */
export async function myCalendarSync(s: ScopedSession) {
  const userId = ownUser(s);
  const company = await settingsRow(s);
  const [row] = await s.tx.select().from(calendarSyncPeople).where(mine(s, userId));
  return {
    company: company?.enabled ?? false,
    on: !row?.optedOut,
    problem: (row?.problem ?? null) as 'mailbox' | 'denied' | null,
  };
}

/** Turns the person's own entries off (what is still to come is taken out) or on again. */
export async function setMyCalendarSync(s: ScopedSession, on: boolean): Promise<void> {
  const userId = ownUser(s);
  // There is no switch to turn while the company's is off.
  if (!(await settingsRow(s))?.enabled) throw new ConflictError('errors.calendar.off');
  const values = { optedOut: !on };
  await s.tx
    .insert(calendarSyncPeople)
    .values({ orgId: s.actor.orgId, userId, ...values })
    .onConflictDoUpdate({
      target: [calendarSyncPeople.orgId, calendarSyncPeople.userId],
      set: { ...values, updatedAt: new Date() },
    });
  await s.audit({
    action: on ? 'calendar.sync.own_on' : 'calendar.sync.own_off',
    entityType: 'core.user',
    entityId: userId,
  });
}
