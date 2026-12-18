import { and, eq, gt, inArray, isNotNull, isNull, lte, ne, or } from '@solarhr/db/orm';
import {
  payrollRuns,
  travelPayments,
  travelPayrollLinks,
  travelSettlements,
  travelTrips,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { trustedSession } from '@solarhr/module-expenses';
import { positionOf } from './pure';
import { payrollHolds } from './settlement';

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
  /**
   * The part of the exposure that payroll will take by itself (in a run being worked out, or carried
   * from a paid one): nothing else may collect it.
   */
  heldByPayrollPaise: string;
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
  const inRuns = await t.tx
    .select({
      tripId: travelPayrollLinks.tripId,
      amount: travelPayrollLinks.amountPaise,
      status: payrollRuns.status,
    })
    .from(travelPayrollLinks)
    .innerJoin(payrollRuns, eq(payrollRuns.id, travelPayrollLinks.runId))
    .where(
      and(
        inArray(travelPayrollLinks.tripId, ids),
        eq(travelPayrollLinks.done, false),
        ne(payrollRuns.status, 'cancelled'),
      ),
    );
  const out: UnsettledAdvance[] = [];
  for (const trip of trips) {
    const settlement = settlements.find((x) => x.tripId === trip.id);
    const own = payments.filter((x) => x.tripId === trip.id);
    const owed = settlement
      ? positionOf(settlement.balancePaise, own).outstandingPaise
      : -(trip.advancePaidPaise ?? 0n);
    const exposure = owed < 0n ? -owed : 0n;
    let held = 0n;
    if (settlement && exposure > 0n) {
      held = await payrollHolds(t, personId, settlement.payrollCarriedPaise, date);
      held += inRuns.filter((l) => l.tripId === trip.id).reduce((a, l) => a + l.amount, 0n);
    }
    out.push({
      tripId: trip.id,
      serial: trip.serial,
      purpose: trip.purpose,
      status: trip.status,
      advancePaidPaise: (trip.advancePaidPaise ?? 0n).toString(),
      paidOn: trip.advancePaidOn ?? '',
      confirmed: Boolean(settlement),
      exposurePaise: exposure.toString(),
      heldByPayrollPaise: (held < exposure ? held : exposure).toString(),
    });
  }
  return out;
}
