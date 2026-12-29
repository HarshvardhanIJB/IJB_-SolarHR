import {
  businessDate,
  calendarItemsOf,
  consumeRateLimit,
  endCalendarFeed,
  findCalendarFeed,
  hashCalendarToken,
  leftOn,
  loadActor,
  withScope,
  type CalendarItem,
} from '@solarhr/core';
import { orgs, people, type Database } from '@solarhr/db';
import { and, eq } from '@solarhr/db/orm';
import { holidaysOfPerson, listLeaveRequests } from '@solarhr/module-leave';
import { listMyInterviews } from '@solarhr/module-recruitment';
import { buildFeed, type FeedEvent } from './ics';

/*
 * What a person's calendar address returns. What goes in a calendar is said once, in core
 * (`calendarItemsOf`), for this address and for the Microsoft 365 writer. The address needs no
 * sign-in, so the login and the employment are checked on every request.
 */

/*
 * How often one address may be read. There is no limit on addresses that are not one: a token of
 * 256 bits cannot be guessed, and counting guesses would let anybody fill the table of counters.
 */
const READS = { window: 3600, max: 60 };

/** How far back the feed keeps what has passed. */
const PAST_DAYS = 90;

const daysAgo = (today: string, days: number) =>
  new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** The lists the calendar is made of: this file and the worker hand in the same three. */
const sources = { listLeaveRequests, holidaysOfPerson, listMyInterviews };

const asFeedEvent = ({ kind, sourceId, ...rest }: CalendarItem): FeedEvent => ({
  uid: `${kind}-${sourceId}@solarhr`,
  ...rest,
});

export type FeedReply =
  { status: 200; body: string } | { status: 404 } | { status: 429; retryAfter: number };

export async function readCalendarFeed(
  db: Database,
  input: { token: string; now?: Date },
): Promise<FeedReply> {
  const now = input.now ?? new Date();
  const found = await findCalendarFeed(db, input.token);
  // One indexed read and nothing written.
  if (!found) return { status: 404 };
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
    if (await leftOn(s, found.userId, now)) {
      // They have left: the address stops for good, not only while they are away.
      await endCalendarFeed(s.tx, s.actor, found.userId, 'exit');
      return { status: 404 };
    }
    const [person] = await s.tx
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, found.orgId), eq(people.userId, found.userId)));
    const { items, leftOut } = await calendarItemsOf(s, {
      personId: person?.id ?? null,
      today,
      since: daysAgo(today, PAST_DAYS),
      holidays: true,
      sources,
    });
    if (person && !leftOut.includes('holiday') && !items.some((i) => i.kind === 'holiday')) {
      // A real state (no seat on the day, or no calendar published), but a feed that loses its
      // holidays should leave a trace.
      console.warn(`[calendar] no holidays found: user=${s.actor.userId}`);
    }
    return { status: 200, body: buildFeed(items.map(asFeedEvent), now) };
  });
}
