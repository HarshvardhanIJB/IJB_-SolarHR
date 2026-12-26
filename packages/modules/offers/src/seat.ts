import { and, eq, inArray, ne, notExists, sql } from '@solarhr/db/orm';
import { joinings, offers } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import type { OfferState } from './state';

/*
 * One offer out per seat: while one is with a candidate, or accepted and not yet joined, no other for
 * the seat is sent or accepted. Others may still be prepared and approved, to go out the moment the
 * seat is free. Once the person has joined, their employment holds the seat and the offer nothing.
 */

/** With a candidate, or accepted and still standing. */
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
        notExists(
          s.tx
            .select({ one: sql`1` })
            .from(joinings)
            .where(and(eq(joinings.offerId, offers.id), eq(joinings.status, 'joined'))),
        ),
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
