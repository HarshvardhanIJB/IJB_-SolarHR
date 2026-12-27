import { and, eq, inArray, ne, notExists, or, sql } from '@solarhr/db/orm';
import { joinings, offers } from '@solarhr/db';
import { ConflictError, NotFoundError, type ScopedSession } from '@solarhr/core';
import { getPositionAsOf } from '@solarhr/module-org';
import { trustedSession } from './context';
import type { OfferState } from './state';

/*
 * One offer out per seat: while one is with a candidate, being revised after it was, or accepted and
 * not yet joined, no other for the seat is sent. Others may still be prepared and approved, to go out
 * the moment the seat is free. Once the person has joined, their employment holds the seat and the
 * offer nothing; and nothing goes out for a seat that will not be empty when its person would start.
 */

/** With a candidate, or accepted and still standing. */
const HOLDS_SEAT: OfferState[] = ['sent', 'revision_requested', 'accepted', 'withdrawal_pending'];

/** What an offer passes through while it is revised: it holds its seat there if it has been out. */
export const REVISION_ROUND: OfferState[] = ['draft', 'rejected', 'pending_approval', 'approved'];

/**
 * True for an offer whose candidate asked for a change, and which since then has neither been sent
 * again nor lapsed. The outer table is named in the text: the query builder drops it from a column.
 */
export const beingRevised = sql<boolean>`(
  select e.kind from offer_events e
   where e.offer_id = offers.id
     and e.kind in ('sent', 'revision_requested', 'expired', 'hold_lapsed')
   order by e.created_at desc limit 1
) = 'revision_requested'`;

type Seat = { id: string; positionId: string };

/** Makes two people acting on offers for one seat take turns, until the transaction ends. */
export async function lockSeat(s: ScopedSession, positionId: string): Promise<void> {
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`offers:seat:${s.actor.orgId}:${positionId}`}))`,
  );
}

/**
 * The state of another offer for the same seat that is in one of `states`, if there is one. Asking
 * about 'revision_requested' also finds a revision that is still on its way back to the candidate.
 */
export async function otherOfferOnSeat(
  s: ScopedSession,
  offer: Seat,
  states: OfferState[] = HOLDS_SEAT,
): Promise<string | undefined> {
  const revisions = states.includes('revision_requested')
    ? and(inArray(offers.state, REVISION_ROUND), beingRevised)
    : undefined;
  const [other] = await s.tx
    .select({ state: offers.state })
    .from(offers)
    .where(
      and(
        eq(offers.orgId, s.actor.orgId),
        eq(offers.positionId, offer.positionId),
        ne(offers.id, offer.id),
        or(inArray(offers.state, states), revisions),
        notExists(
          s.tx
            .select({ one: sql`1` })
            .from(joinings)
            .where(and(eq(joinings.offerId, offers.id), eq(joinings.status, 'joined'))),
        ),
      ),
    )
    .limit(1);
  if (!other) return undefined;
  return states.includes(other.state as OfferState) ? other.state : 'revision_requested';
}

/** Refuses when the seat is held, naming what the other offer is doing so HR knows what to close. */
export async function requireSeatFree(s: ScopedSession, offer: Seat): Promise<void> {
  const state = await otherOfferOnSeat(s, offer);
  if (state) throw new ConflictError(`errors.offers.seatTaken.${state}`);
}

/**
 * Whether somebody is employed in the seat when this offer's person would start: the question
 * conversion asks. A leaver whose last day is before then does not count, so hiring ahead works.
 */
export async function seatFilled(
  s: ScopedSession,
  positionId: string,
  joiningDate: string,
  today: string,
): Promise<boolean> {
  try {
    const on = joiningDate > today ? joiningDate : today;
    return (await getPositionAsOf(trustedSession(s), positionId, on)).filled;
  } catch (error) {
    // Only "there is no such seat then" reads as not free; anything else is a fault to see.
    if (error instanceof NotFoundError) return true;
    throw error;
  }
}
