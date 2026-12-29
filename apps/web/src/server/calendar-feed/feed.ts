import {
  AccessDeniedError,
  businessDate,
  consumeRateLimit,
  findCalendarFeed,
  findOrgIdBySlug,
  hashCalendarToken,
  loadActor,
  turnOffCalendarFeed,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import {
  employments,
  learningNominations,
  learningSessions,
  learningTrainings,
  orgs,
  people,
  type Database,
} from '@solarhr/db';
import { and, eq, gte, ne } from '@solarhr/db/orm';
import { holidaysOfPerson, listLeaveRequests } from '@solarhr/module-leave';
import { listMyInterviews } from '@solarhr/module-recruitment';
import { buildFeed, type FeedEvent } from './ics';

/*
 * What a person's calendar address returns: their own approved leave, the company holidays of
 * their place, the interviews they are on the panel of and the training sessions they are booked
 * on. Nothing else goes in: no pay, no leave reason or type, no candidate, no other person. The
 * address needs no sign-in, so the login and the employment are checked on every request.
 */

/** How often one address may be read, and how often one caller may try an address that is not one. */
const READS = { window: 3600, max: 60 };
const MISSES = { window: 900, max: 30 };

/** How far back the feed keeps what has passed. */
const PAST_DAYS = 90;

const daysAgo = (today: string, days: number) =>
  new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/**
 * One part of the calendar. A login whose roles do not reach it has nothing there. Every other
 * error fails the whole request: a calendar app keeps what it had, where a part silently missing
 * would delete entries from the person's calendar. A part left out is logged, with the login's id
 * and the part's name only.
 */
async function part(
  userId: string,
  name: string,
  work: () => Promise<FeedEvent[]>,
): Promise<FeedEvent[]> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof AccessDeniedError)) throw error;
    console.warn(`[calendar] left out, not allowed: part=${name} user=${userId}`);
    return [];
  }
}

async function eventsOf(
  s: ScopedSession,
  personId: string | null,
  today: string,
): Promise<FeedEvent[]> {
  const since = daysAgo(today, PAST_DAYS);
  const interviews = async () => {
    const upcoming = await listMyInterviews(s, { when: 'upcoming' });
    const past = await listMyInterviews(s, { when: 'past' });
    return [...upcoming.items, ...past.items]
      .filter((i) => i.status !== 'cancelled' && i.localDate >= since)
      .map((i) => ({
        uid: `interview-${i.id}@solarhr`,
        title: `Interview: ${i.openingTitle}`,
        start: new Date(i.startsAt),
        end: new Date(i.endsAt),
      }));
  };
  const leave = (personId: string) => async () =>
    (await listLeaveRequests(s, { personId, status: ['approved'], from: since })).map((r) => ({
      uid: `leave-${r.id}@solarhr`,
      title: r.fromDate === r.toDate && r.startPortion !== 'full' ? 'Leave (half day)' : 'Leave',
      fromDate: r.fromDate,
      toDate: r.effectiveTo ?? r.toDate,
    }));
  const holidays = (personId: string) => async () => {
    // Early in January the days kept from the past are still last year's.
    const year = Number(today.slice(0, 4));
    const years = new Set([Number(since.slice(0, 4)), year, year + 1]);
    const found: FeedEvent[] = [];
    for (const each of years) {
      for (const h of await holidaysOfPerson(s, { personId, year: each })) {
        if (h.date < since) continue;
        found.push({
          uid: `holiday-${h.id}@solarhr`,
          title: `${h.kind === 'optional' ? 'Optional holiday' : 'Holiday'}: ${h.label}`,
          fromDate: h.date,
          toDate: h.date,
        });
      }
    }
    return found;
  };
  // The person's own bookings only, by construction.
  const training = (personId: string) => async () => {
    const rows = await s.tx
      .select({
        id: learningSessions.id,
        name: learningTrainings.name,
        start: learningSessions.startsAt,
        end: learningSessions.endsAt,
      })
      .from(learningNominations)
      .innerJoin(learningSessions, eq(learningSessions.id, learningNominations.sessionId))
      .innerJoin(learningTrainings, eq(learningTrainings.id, learningSessions.trainingId))
      .where(
        and(
          eq(learningNominations.orgId, s.actor.orgId),
          eq(learningNominations.personId, personId),
          eq(learningNominations.status, 'nominated'),
          ne(learningSessions.status, 'cancelled'),
          gte(learningSessions.startsAt, new Date(`${since}T00:00:00Z`)),
        ),
      );
    return rows.map((r) => ({
      uid: `training-${r.id}@solarhr`,
      title: `Training: ${r.name}`,
      start: r.start,
      end: r.end,
    }));
  };
  // Started one after another, never together: they share one database transaction.
  const parts: [string, () => Promise<FeedEvent[]>][] = [
    ['interviews', interviews],
    ...(personId
      ? ([
          ['leave', leave(personId)],
          ['holidays', holidays(personId)],
          ['training', training(personId)],
        ] as [string, () => Promise<FeedEvent[]>][])
      : []),
  ];
  const all: FeedEvent[] = [];
  for (const [name, work] of parts) all.push(...(await part(s.actor.userId!, name, work)));
  return all;
}

export type FeedReply =
  { status: 200; body: string } | { status: 404 } | { status: 429; retryAfter: number };

export async function readCalendarFeed(
  db: Database,
  input: { token: string; orgSlug: string; ipAddress?: string | undefined; now?: Date },
): Promise<FeedReply> {
  const now = input.now ?? new Date();
  const found = await findCalendarFeed(db, input.token);
  if (!found) {
    const orgId = await findOrgIdBySlug(db, input.orgSlug);
    const miss = await consumeRateLimit(
      db,
      orgId,
      // Hashed: the caller chooses the header the address comes from, and its length.
      `calendar-miss:${hashCalendarToken(input.ipAddress ?? 'none').slice(0, 32)}`,
      MISSES,
    );
    return miss.allowed ? { status: 404 } : { status: 429, retryAfter: miss.retryAfter! };
  }
  const limit = await consumeRateLimit(
    db,
    found.orgId,
    `calendar-feed:${hashCalendarToken(input.token).slice(0, 32)}`,
    READS,
  );
  if (!limit.allowed) return { status: 429, retryAfter: limit.retryAfter! };
  const actor = await loadActor(db, { orgId: found.orgId, userId: found.userId });
  if (!actor.active) return { status: 404 };
  const [org] = await db
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, found.orgId));
  const today = businessDate(org!.timezone, now);
  return withScope(db, actor, async (s): Promise<FeedReply> => {
    const [person] = await s.tx
      .select({ id: people.id, active: people.active })
      .from(people)
      .where(and(eq(people.orgId, found.orgId), eq(people.userId, found.userId)));
    if (person) {
      const spells = await s.tx
        .select({ end: employments.endDate })
        .from(employments)
        .where(and(eq(employments.orgId, found.orgId), eq(employments.personId, person.id)));
      const left = spells.length > 0 && spells.every((e) => e.end !== null && e.end < today);
      if (!person.active || left) {
        // They have left: the address stops for good, not only while they are away.
        await turnOffCalendarFeed(s);
        return { status: 404 };
      }
    }
    return { status: 200, body: buildFeed(await eventsOf(s, person?.id ?? null, today), now) };
  });
}
