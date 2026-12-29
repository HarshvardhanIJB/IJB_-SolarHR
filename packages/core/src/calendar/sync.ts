import { createHash, randomUUID } from 'node:crypto';
import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lte,
  ne,
  or,
  sql,
} from '@solarhr/db/orm';
import {
  calendarSyncItems,
  calendarSyncPeople,
  calendarSyncSettings,
  interviewPanel,
  interviews,
  learningNominations,
  learningSessions,
  leaveRequests,
  orgs,
  people,
  users,
  type CalendarEventPayload,
  type Database,
} from '@solarhr/db';
import { businessDate, loadActor, systemActor } from '../access/actor';
import { withScope, type ScopedSession } from '../access/scope';
import { leftOn } from '../notifications/calendar-feed';
import { deliveryAdministrators } from '../notifications/delivery-rules';
import { isSingleMailbox } from '../notifications/email';
import { notify } from '../notifications/service';
import { calendarFirstWrite, calendarSyncPaused } from './events';
import { calendarItemsOf, type CalendarItem, type CalendarSources } from './items';
import { CalendarError, STAND_IN_EVENT, type CalendarWriter } from './writer';

/*
 * Keeping each person's Microsoft 365 calendar in step, run by the worker and never inside the
 * request that changed something:
 *
 *   plan  what should be in each person's calendar (items.ts) is set against what the table says
 *         was written, and the differences are queued in the table (the outbox);
 *   send  each queued entry is written or removed, and only Microsoft's yes marks it done.
 *
 * The rules, as for message delivery (notifications/delivery.ts):
 *  - Not set up: entries wait. A demo and a development machine have a stand-in that sends nothing.
 *  - A mailbox that is not there, or that the app may not use, is that person's problem only: shown,
 *    and not tried again until an administrator asks or the address changes.
 *  - A failure that looks like our set-up, or an outage, holds one entry. Writing pauses on a
 *    SECOND person failing such a way with no success between, or on a failed check. An outage's
 *    pause ends by itself; any other ends with a check that succeeds.
 *  - A create whose answer is not known is looked for by its mark before it is sent again.
 *  - An entry that is over is left where it is. Only what is still to come is ever taken out.
 */

/** How far back the lists are read: a change to something recent still reaches its entry. */
const PAST_DAYS = 90;
const OUTAGE_PAUSE_MS = 15 * 60 * 1000;
const CLAIM_MS = 2 * 60 * 1000;
const MAX_WAIT_MS = 60 * 60 * 1000;
const PER_RUN = 300;

export const CHECK_TITLE = 'SolarHR connection check';

const UNEXPECTED = 'Something went wrong writing this entry.';
export const WORKER_NOT_SET_UP = 'The background service has no Microsoft app set up.';

type Item = typeof calendarSyncItems.$inferSelect;
type Settings = typeof calendarSyncSettings.$inferSelect;
type Problem = 'mailbox' | 'denied';

export interface CalendarSyncResult {
  written: number;
  removed: number;
  failed: number;
  /** People whose entries could not be worked out this time. */
  skipped: number;
}

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The instant at which a day begins in a time zone. */
function startOfDay(date: string, timeZone: string): Date {
  const utc = Date.parse(`${date}T00:00:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
      .formatToParts(new Date(utc))
      .map((part) => [part.type, Number(part.value)]),
  ) as Record<'year' | 'month' | 'day' | 'hour' | 'minute', number>;
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return new Date(utc - (wall - utc));
}

const wall = (instant: Date) => instant.toISOString().slice(0, 19);

const showAs = { leave: 'oof', holiday: 'free', interview: 'busy', training: 'busy' } as const;

/** One calendar item as it is sent, and when it is over. */
export function calendarEvent(
  item: CalendarItem,
  timeZone: string,
): { event: CalendarEventPayload; endsAt: Date } {
  const shared = { title: item.title.slice(0, 255), showAs: showAs[item.kind] };
  if ('fromDate' in item) {
    const after = addDays(item.toDate, 1);
    return {
      event: {
        ...shared,
        allDay: true,
        start: `${item.fromDate}T00:00:00`,
        end: `${after}T00:00:00`,
        timeZone,
      },
      endsAt: startOfDay(after, timeZone),
    };
  }
  return {
    event: {
      ...shared,
      allDay: false,
      start: wall(item.start),
      end: wall(item.end),
      timeZone: 'UTC',
    },
    endsAt: item.end,
  };
}

const hashOf = (mailbox: string, event: CalendarEventPayload) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        mailbox,
        event.title,
        event.allDay,
        event.start,
        event.end,
        event.timeZone,
        event.showAs,
      ]),
    )
    .digest('hex');

/** An address an entry can be written to: not the stand-in one a phone-only login is given. */
const workMailbox = (email: string) =>
  isSingleMailbox(email) && !email.endsWith('.invalid') ? email.toLowerCase() : null;

const itemIs = (item: { orgId: string; id: string }) =>
  and(eq(calendarSyncItems.orgId, item.orgId), eq(calendarSyncItems.id, item.id));

const personIs = (orgId: string, userId: string) =>
  and(eq(calendarSyncPeople.orgId, orgId), eq(calendarSyncPeople.userId, userId));

async function setPerson(
  s: ScopedSession,
  userId: string,
  values: Partial<typeof calendarSyncPeople.$inferInsert>,
): Promise<void> {
  await s.tx
    .insert(calendarSyncPeople)
    .values({ orgId: s.actor.orgId, userId, ...values })
    .onConflictDoUpdate({
      target: [calendarSyncPeople.orgId, calendarSyncPeople.userId],
      set: { ...values, updatedAt: new Date() },
    });
}

/** Forgets people's problems and puts their refused entries back in the queue. */
export async function clearCalendarProblems(
  s: ScopedSession,
  which: { only?: Problem; userIds?: string[] },
): Promise<number> {
  const cleared = await s.tx
    .update(calendarSyncPeople)
    .set({
      problem: null,
      problemAt: null,
      problemMailbox: null,
      notBefore: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(calendarSyncPeople.orgId, s.actor.orgId),
        isNotNull(calendarSyncPeople.problem),
        which.only ? eq(calendarSyncPeople.problem, which.only) : undefined,
        which.userIds ? inArray(calendarSyncPeople.userId, which.userIds) : undefined,
      ),
    )
    .returning({ userId: calendarSyncPeople.userId });
  if (cleared.length) {
    await s.tx
      .update(calendarSyncItems)
      .set({ state: 'pending', attempts: 0, lastError: null, nextAttemptAt: null })
      .where(
        and(
          eq(calendarSyncItems.orgId, s.actor.orgId),
          eq(calendarSyncItems.state, 'failed'),
          inArray(
            calendarSyncItems.userId,
            cleared.map((row) => row.userId),
          ),
        ),
      );
  }
  return cleared.length;
}

/** What can be logged of an error: its kind and code, never its words, which may hold data. */
export function errorLabel(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } };
  const found = [code, cause?.code].find((c) => typeof c === 'string');
  return typeof found === 'string' ? `${error.name} ${found}` : error.name;
}

/* ── plan ─────────────────────────────────────────────────────────────────────────────────── */

/** Who could have something to write or take out, found cheaply before anything is read in full. */
async function candidates(
  db: Database,
  settings: Settings,
  today: string,
  now: Date,
): Promise<string[]> {
  const { orgId } = settings;
  const found = new Set<string>();
  const add = (rows: { userId: string | null }[]) => {
    for (const row of rows) if (row.userId) found.add(row.userId);
  };
  add(
    await db
      .selectDistinct({ userId: calendarSyncItems.userId })
      .from(calendarSyncItems)
      .where(
        and(
          eq(calendarSyncItems.orgId, orgId),
          ne(calendarSyncItems.kind, 'check'),
          // Something still to come, or not yet settled. What is written and over is at rest.
          or(
            inArray(calendarSyncItems.state, ['pending', 'failed']),
            and(eq(calendarSyncItems.state, 'written'), gt(calendarSyncItems.endsAt, now)),
          ),
        ),
      ),
  );
  if (!settings.enabled) return [...found];
  add(
    await db
      .selectDistinct({ userId: people.userId })
      .from(leaveRequests)
      .innerJoin(people, eq(people.id, leaveRequests.personId))
      .where(
        and(
          eq(leaveRequests.orgId, orgId),
          eq(leaveRequests.status, 'approved'),
          gte(leaveRequests.toDate, today),
        ),
      ),
  );
  add(
    await db
      .selectDistinct({ userId: interviewPanel.userId })
      .from(interviewPanel)
      .innerJoin(interviews, eq(interviews.id, interviewPanel.interviewId))
      .where(
        and(
          eq(interviews.orgId, orgId),
          isNull(interviewPanel.removedAt),
          ne(interviews.status, 'cancelled'),
          gte(interviews.endsAt, now),
        ),
      ),
  );
  add(
    await db
      .selectDistinct({ userId: people.userId })
      .from(learningNominations)
      .innerJoin(learningSessions, eq(learningSessions.id, learningNominations.sessionId))
      .innerJoin(people, eq(people.id, learningNominations.personId))
      .where(
        and(
          eq(learningNominations.orgId, orgId),
          eq(learningNominations.status, 'nominated'),
          gte(learningSessions.endsAt, now),
        ),
      ),
  );
  if (settings.holidays) {
    add(await db.select({ userId: people.userId }).from(people).where(eq(people.orgId, orgId)));
  }
  return [...found];
}

/** Queues what differs between what one person's calendar should hold and what was written. */
async function planPerson(
  db: Database,
  settings: Settings,
  userId: string,
  input: { sources: CalendarSources; timeZone: string; now: Date },
): Promise<void> {
  const { orgId } = settings;
  const { now, timeZone } = input;
  const today = businessDate(timeZone, now);
  const actor = await loadActor(db, { orgId, userId });
  await withScope(db, actor, async (s) => {
    const [user] = await s.tx
      .select({ email: users.email })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.id, userId)));
    const [mine] = await s.tx.select().from(calendarSyncPeople).where(personIs(orgId, userId));
    const mailbox = user ? workMailbox(user.email) : null;
    const eligible =
      settings.enabled &&
      actor.active &&
      actor.userType === 'staff' &&
      !mine?.optedOut &&
      mailbox !== null &&
      !(await leftOn(s, userId, now));
    // Another address is tried afresh.
    if (mine?.problem && mailbox && mine.problemMailbox !== mailbox) {
      await clearCalendarProblems(s, { userIds: [userId] });
    }

    const wanted = new Map<string, ReturnType<typeof calendarEvent> & { item: CalendarItem }>();
    let leftOut: string[] = [];
    if (eligible) {
      const [person] = await s.tx
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.orgId, orgId), eq(people.userId, userId)));
      const found = await calendarItemsOf(s, {
        personId: person?.id ?? null,
        today,
        since: addDays(today, -PAST_DAYS),
        holidays: settings.holidays,
        sources: input.sources,
      });
      leftOut = found.leftOut;
      if (settings.holidays && person && !found.items.some((i) => i.kind === 'holiday')) {
        // A real state (no seat on the day, or no calendar published), but written holidays are
        // about to be taken out: it should leave a trace.
        const [held] = await s.tx
          .select({ id: calendarSyncItems.id })
          .from(calendarSyncItems)
          .where(
            and(
              eq(calendarSyncItems.orgId, orgId),
              eq(calendarSyncItems.userId, userId),
              eq(calendarSyncItems.kind, 'holiday'),
              eq(calendarSyncItems.state, 'written'),
              gt(calendarSyncItems.endsAt, now),
            ),
          )
          .limit(1);
        if (held) console.warn(`[calendar] no holidays found: user=${userId}`);
      }
      for (const item of found.items) {
        wanted.set(`${item.kind}:${item.sourceId}`, { item, ...calendarEvent(item, timeZone) });
      }
    }

    const rows = await s.tx
      .select()
      .from(calendarSyncItems)
      .where(
        and(
          eq(calendarSyncItems.orgId, orgId),
          eq(calendarSyncItems.userId, userId),
          ne(calendarSyncItems.kind, 'check'),
        ),
      )
      .for('update');
    const written = new Set<string>();
    for (const row of rows) {
      const key = `${row.kind}:${row.sourceId}`;
      const next = row.mailbox === mailbox ? wanted.get(key) : undefined;
      const fresh = { attempts: 0, nextAttemptAt: null, lastError: null, updatedAt: now };
      if (next) {
        written.add(key);
        const hash = hashOf(row.mailbox, next.event);
        if (row.state === 'removed') {
          if (next.endsAt <= now) continue;
          await s.tx
            .update(calendarSyncItems)
            .set({
              ...fresh,
              wanted: next.event,
              wantedHash: hash,
              endsAt: next.endsAt,
              state: 'pending',
              eventId: null,
              sentHash: null,
              maybeCreated: false,
              generation: row.generation + 1,
            })
            .where(itemIs(row));
        } else if (row.wantedHash !== hash) {
          await s.tx
            .update(calendarSyncItems)
            .set({
              ...fresh,
              wanted: next.event,
              wantedHash: hash,
              endsAt: next.endsAt,
              state: row.sentHash === hash ? 'written' : 'pending',
            })
            .where(itemIs(row));
        }
        continue;
      }
      if (row.wanted === null || row.endsAt <= now) continue;
      // A part that could not be read says nothing about what is in it.
      if (eligible && row.mailbox === mailbox && leftOut.includes(row.kind)) continue;
      if (!row.eventId && !row.maybeCreated) {
        await s.tx.delete(calendarSyncItems).where(itemIs(row));
      } else {
        await s.tx
          .update(calendarSyncItems)
          .set({ ...fresh, wanted: null, wantedHash: null, state: 'pending' })
          .where(itemIs(row));
      }
    }
    for (const [key, next] of wanted) {
      if (written.has(key) || next.endsAt <= now) continue;
      await s.tx
        .insert(calendarSyncItems)
        .values({
          orgId,
          userId,
          kind: next.item.kind,
          sourceId: next.item.sourceId,
          mailbox: mailbox!,
          wanted: next.event,
          wantedHash: hashOf(mailbox!, next.event),
          endsAt: next.endsAt,
        })
        .onConflictDoNothing();
    }
    // What never reached Microsoft and is over will never be written.
    await s.tx
      .delete(calendarSyncItems)
      .where(
        and(
          eq(calendarSyncItems.orgId, orgId),
          eq(calendarSyncItems.userId, userId),
          ne(calendarSyncItems.kind, 'check'),
          ne(calendarSyncItems.state, 'written'),
          isNull(calendarSyncItems.eventId),
          eq(calendarSyncItems.maybeCreated, false),
          lte(calendarSyncItems.endsAt, now),
        ),
      );
  });
}

/* ── pause ────────────────────────────────────────────────────────────────────────────────── */

export const calendarPauseInForce = (
  settings: Pick<Settings, 'pausedAt' | 'resumeAfter'>,
  at: Date,
) => settings.pausedAt !== null && (settings.resumeAfter === null || settings.resumeAfter > at);

async function lockSettings(s: ScopedSession): Promise<Settings> {
  const [row] = await s.tx
    .select()
    .from(calendarSyncSettings)
    .where(eq(calendarSyncSettings.orgId, s.actor.orgId))
    .for('update');
  return row!;
}

async function changeSettings(
  s: ScopedSession,
  values: Partial<typeof calendarSyncSettings.$inferInsert>,
): Promise<void> {
  await s.tx
    .update(calendarSyncSettings)
    .set(values)
    .where(eq(calendarSyncSettings.orgId, s.actor.orgId));
}

/** Pauses writing, telling administrators once until something has worked again. */
async function pause(s: ScopedSession, settings: Settings, error: CalendarError, now: Date) {
  const inForce = calendarPauseInForce(settings, now);
  const resumeAfter = error.kind === 'temporary' ? new Date(now.getTime() + OUTAGE_PAUSE_MS) : null;
  await changeSettings(s, {
    pausedAt: inForce ? settings.pausedAt : now,
    reason: error.message,
    // One that waits for a check is not turned into one that ends by itself.
    resumeAfter: inForce && settings.resumeAfter === null ? null : resumeAfter,
    suspectUserId: null,
  });
  if (settings.pausedAt === null) {
    await notify(s, {
      event: calendarSyncPaused,
      recipients: await deliveryAdministrators(s),
      vars: {},
      link: { path: '/staff/settings/calendars' },
    });
  }
  console.warn(`[calendar] writing paused: ${error.message}`);
}

/* ── send ─────────────────────────────────────────────────────────────────────────────────── */

/** What one entry's write or removal came to, written together with what it means for the rest. */
async function settle(
  s: ScopedSession,
  sent: Item,
  outcome: { eventId: string | null } | { error: CalendarError },
  now: Date,
): Promise<'written' | 'removed' | 'failed' | 'waiting'> {
  const settings = await lockSettings(s);
  const [row] = await s.tx.select().from(calendarSyncItems).where(itemIs(sent)).for('update');
  if (!row) return 'waiting';
  const removal = sent.wanted === null;
  const [user] = await s.tx
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.orgId, row.orgId), eq(users.id, row.userId)));
  /** False for an entry left at an address the person no longer signs in with. */
  const current = user !== undefined && workMailbox(user.email) === row.mailbox;
  const [person] = await s.tx
    .select()
    .from(calendarSyncPeople)
    .where(personIs(row.orgId, row.userId));
  const set = (values: Partial<typeof calendarSyncItems.$inferInsert>) =>
    s.tx
      .update(calendarSyncItems)
      .set({ claimedAt: null, updatedAt: now, ...values })
      .where(itemIs(row));

  // A mailbox that is gone (a leaver's) has nothing left in it. One the person no longer signs in
  // with may only have been renamed: that entry is not shown as taken out.
  const gone = removal && current && !('eventId' in outcome) && outcome.error.kind === 'mailbox';
  if (gone) outcome = { eventId: null };

  if ('eventId' in outcome) {
    // Something got through: nothing is suspected, and an outage's pause that has run out is over.
    // A mailbox found gone is not Microsoft accepting anything.
    if (!gone)
      await changeSettings(s, {
        suspectUserId: null,
        lastSuccessAt: now,
        ...(calendarPauseInForce(settings, now)
          ? {}
          : { pausedAt: null, reason: null, resumeAfter: null }),
      });
    const done = { attempts: 0, nextAttemptAt: null, lastError: null, maybeCreated: false };
    if (removal) {
      if (row.kind === 'check') {
        await s.tx.delete(calendarSyncItems).where(itemIs(row));
      } else if (row.wanted === null) {
        await set({ ...done, state: 'removed', eventId: null, sentHash: null });
      } else {
        // Wanted again while it was being taken out.
        await set({
          ...done,
          state: 'pending',
          eventId: null,
          sentHash: null,
          generation: row.generation + 1,
        });
      }
      return 'removed';
    }
    await set({
      ...done,
      eventId: outcome.eventId,
      sentHash: sent.wantedHash,
      state: row.wantedHash === sent.wantedHash ? 'written' : 'pending',
    });
    if (person?.heldAt) await setPerson(s, row.userId, { heldAt: null });
    if (!person?.noticedAt) {
      await setPerson(s, row.userId, { noticedAt: now });
      await notify(s, {
        event: calendarFirstWrite,
        recipients: [row.userId],
        vars: {},
        link: { path: '/staff/account/security' },
      });
    }
    return 'written';
  }

  const { error } = outcome;
  const attempts = row.attempts + 1;
  const backoff = Math.min(MAX_WAIT_MS, 60_000 * 2 ** Math.min(attempts - 1, 10));
  const waitMs = error.retryAfterSeconds === undefined ? backoff : error.retryAfterSeconds * 1000;
  const mine = error.kind === 'mailbox' || error.kind === 'denied';
  const final = mine || error.kind === 'rejected';
  await set({
    attempts,
    state: final ? 'failed' : 'pending',
    lastError:
      removal && !current
        ? `Not taken out of the calendar at an earlier address. ${error.message}`
        : error.message,
    nextAttemptAt: final ? null : new Date(now.getTime() + waitMs),
    maybeCreated: sent.maybeCreated || error.maybeCreated,
  });
  // Trouble at an old address says nothing of the person's mailbox now, or of our set-up.
  if (!current) return final ? 'failed' : 'waiting';
  if (mine) {
    await setPerson(s, row.userId, {
      problem: error.kind as Problem,
      problemAt: now,
      problemMailbox: row.mailbox,
    });
  }
  if (error.kind === 'throttled') {
    await setPerson(s, row.userId, { notBefore: new Date(now.getTime() + waitMs) });
  }
  // Refused in a pause, and refused again after something has got through: theirs alone.
  const theirs =
    error.kind === 'denied' &&
    person?.heldAt &&
    settings.lastSuccessAt &&
    settings.lastSuccessAt > person.heldAt;
  if (!theirs && ['denied', 'auth', 'temporary'].includes(error.kind)) {
    const witness = settings.suspectUserId;
    if (witness && witness !== row.userId) {
      await pause(s, settings, error, now);
      // It was the set-up, not the two mailboxes: they wait with everyone else.
      if (error.kind === 'denied') {
        await clearCalendarProblems(s, { only: 'denied', userIds: [witness, row.userId] });
        await setPerson(s, witness, { heldAt: now });
        await setPerson(s, row.userId, { heldAt: now });
      }
      return 'waiting';
    }
    await changeSettings(s, { suspectUserId: row.userId });
  }
  return final ? 'failed' : 'waiting';
}

async function sendDue(
  db: Database,
  orgId: string,
  writer: CalendarWriter,
  now: () => Date,
  limit: number,
  result: CalendarSyncResult,
): Promise<void> {
  const ofOrg = eq(calendarSyncSettings.orgId, orgId);
  const paused = async () => {
    const [settings] = await db.select().from(calendarSyncSettings).where(ofOrg);
    return calendarPauseInForce(settings!, now());
  };
  if (await paused()) return;
  const due = await db
    .select({ item: calendarSyncItems })
    .from(calendarSyncItems)
    .leftJoin(
      calendarSyncPeople,
      and(
        eq(calendarSyncPeople.orgId, calendarSyncItems.orgId),
        eq(calendarSyncPeople.userId, calendarSyncItems.userId),
      ),
    )
    .where(
      and(
        eq(calendarSyncItems.orgId, orgId),
        eq(calendarSyncItems.state, 'pending'),
        or(isNull(calendarSyncItems.nextAttemptAt), lte(calendarSyncItems.nextAttemptAt, now())),
        or(
          isNull(calendarSyncItems.claimedAt),
          lte(calendarSyncItems.claimedAt, new Date(now().getTime() - CLAIM_MS)),
        ),
        // A person's problem holds what would be written, never what should be taken out.
        or(isNull(calendarSyncItems.wanted), isNull(calendarSyncPeople.problem)),
        or(isNull(calendarSyncPeople.notBefore), lte(calendarSyncPeople.notBefore, now())),
      ),
    )
    // Removals first: what should no longer be seen.
    .orderBy(sql`(${calendarSyncItems.wanted} is not null)`, asc(calendarSyncItems.createdAt))
    .limit(limit);

  const stopped = new Set<string>();
  for (const { item } of due) {
    // By mailbox: trouble at an address left behind does not hold the one in use.
    const at = `${item.userId}:${item.mailbox}`;
    if (stopped.has(at)) continue;
    if (await paused()) return;
    // Marked before anything leaves: a create cut short is then looked for, not repeated.
    const [claimed] = await db
      .update(calendarSyncItems)
      .set({
        claimedAt: now(),
        // From here on what Microsoft holds is not known until it says yes.
        sentHash: null,
        ...(item.wanted && !item.eventId ? { maybeCreated: true } : {}),
      })
      .where(
        and(
          itemIs(item),
          eq(calendarSyncItems.state, 'pending'),
          or(
            isNull(calendarSyncItems.claimedAt),
            lte(calendarSyncItems.claimedAt, new Date(now().getTime() - CLAIM_MS)),
          ),
        ),
      )
      .returning({ id: calendarSyncItems.id });
    if (!claimed) continue;
    let outcome: { eventId: string | null } | { error: CalendarError };
    try {
      if (item.wanted) {
        outcome = await writer.put({
          mailbox: item.mailbox,
          itemId: item.id,
          eventId: item.eventId,
          transactionId: `${item.id}-${item.generation}`,
          event: item.wanted,
          mayExist: item.maybeCreated,
        });
      } else {
        await writer.remove({ mailbox: item.mailbox, itemId: item.id, eventId: item.eventId });
        outcome = { eventId: null };
      }
    } catch (error) {
      if (!(error instanceof CalendarError)) {
        console.warn(`[calendar] write failed: item=${item.id} error=${errorLabel(error)}`);
      }
      outcome = {
        error:
          error instanceof CalendarError
            ? error
            : new CalendarError(UNEXPECTED, 'temporary', { maybeCreated: true }),
      };
    }
    const done = await withScope(db, systemActor(orgId), (s) => settle(s, item, outcome, now()));
    if (done === 'written') result.written += 1;
    if (done === 'removed') result.removed += 1;
    if (done === 'failed') result.failed += 1;
    // One person's trouble is tried once a run.
    if (done !== 'removed' && 'error' in outcome && outcome.error.kind !== 'rejected') {
      stopped.add(at);
    }
  }
}

/* ── check ────────────────────────────────────────────────────────────────────────────────── */

/** The check an administrator asked for: their own mailbox, one test entry written and removed. */
async function runCheck(
  db: Database,
  settings: Settings,
  writer: CalendarWriter | null,
  timeZone: string,
  now: Date,
): Promise<void> {
  const { orgId, checkRequestedAt, checkedAt, checkRequestedBy } = settings;
  if (!checkRequestedAt || !checkRequestedBy) return;
  if (checkedAt && checkedAt >= checkRequestedAt) return;
  const [user] = await db
    .select({ email: users.email, status: users.status })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.id, checkRequestedBy)));
  const mailbox = user?.status === 'active' ? workMailbox(user.email) : null;
  const answer = (error: CalendarError | null) =>
    withScope(db, systemActor(orgId), async (s) => {
      const held = await lockSettings(s);
      await changeSettings(s, { checkedAt: now, checkError: error?.message ?? null });
      if (!error) {
        await changeSettings(s, {
          lastSuccessAt: now,
          pausedAt: null,
          reason: null,
          resumeAfter: null,
          suspectUserId: null,
        });
        await clearCalendarProblems(s, { only: 'denied' });
        await clearCalendarProblems(s, { userIds: [checkRequestedBy] });
      } else if (['auth', 'denied', 'temporary'].includes(error.kind)) {
        await pause(s, held, error, now);
      }
    });
  if (!writer) {
    // The web service has the settings and this one does not.
    await answer(new CalendarError(WORKER_NOT_SET_UP, 'rejected'));
    return;
  }
  if (!mailbox) {
    await answer(new CalendarError('Your login has no work e-mail address.', 'mailbox'));
    return;
  }
  const id = randomUUID();
  const starts = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const { event } = calendarEvent(
    {
      kind: 'holiday',
      sourceId: id,
      title: CHECK_TITLE,
      fromDate: businessDate(timeZone, starts),
      toDate: businessDate(timeZone, starts),
    },
    timeZone,
  );
  // On record before anything leaves, so that an entry left behind is still taken out.
  await db.insert(calendarSyncItems).values({
    id,
    orgId,
    userId: checkRequestedBy,
    kind: 'check',
    sourceId: id,
    mailbox,
    maybeCreated: true,
    claimedAt: now,
    endsAt: starts,
  });
  const row = itemIs({ orgId, id });
  try {
    const { leftover } = await writer.check({ mailbox, itemId: id, event });
    if (leftover) {
      await db.update(calendarSyncItems).set({ eventId: leftover, claimedAt: null }).where(row);
    } else {
      await db.delete(calendarSyncItems).where(row);
    }
    await answer(null);
  } catch (error) {
    const failure =
      error instanceof CalendarError ? error : new CalendarError(UNEXPECTED, 'temporary');
    if (failure.maybeCreated) {
      await db.update(calendarSyncItems).set({ claimedAt: null }).where(row);
    } else {
      await db.delete(calendarSyncItems).where(row);
    }
    await answer(failure);
  }
}

/* ── the job ──────────────────────────────────────────────────────────────────────────────── */

/**
 * One run over every organisation that has ever set the switch. `writer` is null on a real site
 * with no Microsoft app: entries are queued and wait.
 */
export async function runCalendarSync(
  db: Database,
  input: {
    writer: CalendarWriter | null;
    sources: CalendarSources;
    now?: () => Date;
    limit?: number;
  },
): Promise<CalendarSyncResult> {
  const now = input.now ?? (() => new Date());
  const result: CalendarSyncResult = { written: 0, removed: 0, failed: 0, skipped: 0 };
  const all = await db
    .select({ settings: calendarSyncSettings, timeZone: orgs.timezone })
    .from(calendarSyncSettings)
    .innerJoin(orgs, eq(orgs.id, calendarSyncSettings.orgId));
  for (const { settings, timeZone } of all) {
    const { orgId } = settings;
    const today = businessDate(timeZone, now());
    for (const userId of await candidates(db, settings, today, now())) {
      try {
        await planPerson(db, settings, userId, {
          sources: input.sources,
          timeZone,
          now: now(),
        });
      } catch (error) {
        // Nothing of theirs is changed; the next run tries again. No message: it may hold data.
        result.skipped += 1;
        console.warn(`[calendar] not worked out: user=${userId} error=${errorLabel(error)}`);
      }
    }
    const { writer } = input;
    await runCheck(db, settings, writer, timeZone, now());
    if (!writer) continue;
    if (writer.name === 'graph') {
      // What a stand-in "wrote" never reached Microsoft.
      await db
        .update(calendarSyncItems)
        .set({ state: 'pending', sentHash: null, eventId: null, maybeCreated: false })
        .where(
          and(
            eq(calendarSyncItems.orgId, orgId),
            like(calendarSyncItems.eventId, `${STAND_IN_EVENT}%`),
          ),
        );
    }
    await sendDue(db, orgId, writer, now, input.limit ?? PER_RUN, result);
  }
  return result;
}
