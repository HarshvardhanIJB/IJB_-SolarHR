import { and, eq, inArray, ne, sql } from '@solarhr/db/orm';
import { offers } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import type { OfferState } from './state';

/*
 * One seat, one hire: while an offer is with a candidate, or accepted and still standing, no other
 * offer for the seat goes on to approval or out. A draft or an approved offer not yet sent holds
 * nothing.
 */

/** With a candidate, or accepted and not yet taken back. */
const HOLDS_SEAT: OfferState[] = ['sent', 'revision_requested', 'accepted', 'withdrawal_pending'];

type Seat = { id: string; positionId: string };

/** Makes two people acting on offers for one seat take turns, until the transaction ends. */
export async function lockSeat(s: ScopedSession, positionId: string): Promise<void> {
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`offers:seat:${s.actor.orgId}:${positionId}`}))`,
  );
}

/** The state of another offer for the same seat that is in one of `states`, if there is one. */
export async function otherOfferOnSeat(
  s: ScopedSession,
  offer: Seat,
  states: OfferState[] = HOLDS_SEAT,
): Promise<string | undefined> {
  const [other] = await s.tx
    .select({ state: offers.state })
    .from(offers)
    .where(
      and(
        eq(offers.orgId, s.actor.orgId),
        eq(offers.positionId, offer.positionId),
        ne(offers.id, offer.id),
        inArray(offers.state, states),
      ),
    )
    .limit(1);
  return other?.state;
}

/** Refuses when the seat is held, naming what the other offer is doing so HR knows what to close. */
export async function requireSeatFree(s: ScopedSession, offer: Seat): Promise<void> {
  const state = await otherOfferOnSeat(s, offer);
  if (state) throw new ConflictError(`errors.offers.seatTaken.${state}`);
}
