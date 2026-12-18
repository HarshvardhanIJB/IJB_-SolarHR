import { and, eq, gt, inArray, isNotNull, isNull, lte, or } from '@solarhr/db/orm';
import { travelPayments, travelSettlements, travelTrips } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { trustedSession } from '@solarhr/module-expenses';
import { positionOf } from './pure';

export interface UnsettledAdvance {
  tripId: string;
  serial: string | null;
  purpose: string;
  status: string;
  /** The advance paid, in paise as digits. */
  advancePaidPaise: string;
  paidOn: string;
  /** True once the settlement was confirmed (its balance is known). */
  confirmed: boolean;
  /**
   * What the person may still have to give back, in paise as digits: the whole advance until the
   * settlement is confirmed, afterwards what is still owed by them (zero when the balance goes the other way).
   */
  exposurePaise: string;
}

/**
 * The advances a person still holds on `date`: paid on or before it, not settled by it. A final
 * settlement (WP-37) reads this to show or recover what the person owes. It reads as the system, so
 * the caller has already checked their own right to see this person.
 */
export async function unsettledAdvances(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<UnsettledAdvance[]> {
  const t = trustedSession(s);
  const trips = await t.tx
    .select()
    .from(travelTrips)
    .where(
      and(
        eq(travelTrips.orgId, t.actor.orgId),
        eq(travelTrips.personId, personId),
        isNotNull(travelTrips.advancePaidPaise),
        lte(travelTrips.advancePaidOn, date),
        or(isNull(travelTrips.settledOn), gt(travelTrips.settledOn, date)),
      ),
    )
    .orderBy(travelTrips.advancePaidOn);
  if (trips.length === 0) return [];
  const ids = trips.map((x) => x.id);
  const settlements = await t.tx
    .select()
    .from(travelSettlements)
    .where(inArray(travelSettlements.tripId, ids));
  const payments = await t.tx
    .select()
    .from(travelPayments)
    .where(inArray(travelPayments.tripId, ids));
  return trips.map((trip) => {
    const settlement = settlements.find((x) => x.tripId === trip.id);
    const own = payments.filter((x) => x.tripId === trip.id);
    const owed = settlement
      ? positionOf(settlement.balancePaise, own).outstandingPaise
      : -(trip.advancePaidPaise ?? 0n);
    return {
      tripId: trip.id,
      serial: trip.serial,
      purpose: trip.purpose,
      status: trip.status,
      advancePaidPaise: (trip.advancePaidPaise ?? 0n).toString(),
      paidOn: trip.advancePaidOn ?? '',
      confirmed: Boolean(settlement),
      exposurePaise: (owed < 0n ? -owed : 0n).toString(),
    };
  });
}
