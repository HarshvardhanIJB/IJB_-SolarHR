import { and, eq, inArray, ne } from '@solarhr/db/orm';
import { alias } from '@solarhr/db/pg-core';
import {
  payrollRunPeople,
  payrollRuns,
  travelPayments,
  travelPayrollLinks,
  travelSettlements,
  travelTrips,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { trustedSession } from '@solarhr/module-expenses';
import {
  paidReleaseWhere,
  registerPayrollInputSource,
  registerRunPaidHook,
  type PayrollInputItem,
  type RunMoveEvent,
} from '@solarhr/module-payroll-run';
import {
  AUDIT,
  PAYROLL_RECOVERY_TYPE,
  PAYROLL_SOURCE_KEY,
  PAYROLL_SOURCE_LABEL,
} from './constants';
import { positionOf } from './pure';
import { recordEvent } from './trail';
import { tellTraveller } from './notify';

/*
 * Recovery from salary (EXP-06). A settled trip whose balance is owed by the traveller can be recovered
 * through payroll: the payroll run asks this source, on every compute, for the amounts still owed by
 * its people whose settlement says "recover from salary", and each arrives as a recovery line (the
 * run's own priority and carry-forward rules apply). A trip is held by one run at a time (the link is
 * rewritten on every compute of that run); when the run is paid the amount counts as recovered: from
 * then on it is payroll's, deducted or carried forward by the engine. A person whose pay is held has
 * not been paid: the link waits for the run that releases the hold.
 */

export const itemCode = (tripId: string) => `t${tripId.replace(/-/g, '').slice(0, 12)}_r`;

let registered = false;

export function registerTravelPayrollSource(): void {
  if (registered) return;
  registered = true;
  registerPayrollInputSource({
    key: PAYROLL_SOURCE_KEY,
    label: PAYROLL_SOURCE_LABEL,
    async load(s, { run, people, purpose }) {
      const out = new Map<string, PayrollInputItem[]>();
      if (run.kind !== 'regular' || people.length === 0) return out;
      const t = trustedSession(s);
      const orgId = t.actor.orgId;
      const [state] = await t.tx
        .select({ status: payrollRuns.status })
        .from(payrollRuns)
        .where(eq(payrollRuns.id, run.id));
      const sealed = state && ['locked', 'paid'].includes(state.status);
      const personIds = people.map((x) => x.personId);
      const items = (
        rows: { tripId: string; serial: string | null; personId: string; amount: bigint }[],
      ) => {
        for (const row of rows) {
          const list = out.get(row.personId) ?? [];
          list.push({
            code: itemCode(row.tripId),
            label: `Travel advance recovery ${row.serial ?? ''}`.trim(),
            kind: 'recovery',
            amount: row.amount,
            recoveryType: PAYROLL_RECOVERY_TYPE,
          });
          out.set(row.personId, list);
        }
      };
      if (sealed) {
        const linked = await t.tx
          .select({
            tripId: travelPayrollLinks.tripId,
            personId: travelPayrollLinks.personId,
            amount: travelPayrollLinks.amountPaise,
            serial: travelTrips.serial,
          })
          .from(travelPayrollLinks)
          .innerJoin(travelTrips, eq(travelTrips.id, travelPayrollLinks.tripId))
          .where(and(eq(travelPayrollLinks.orgId, orgId), eq(travelPayrollLinks.runId, run.id)));
        items(linked);
        return out;
      }
      // The trips this run may take: owed by the person, to be recovered from salary, this entity,
      // not held by another live run.
      const open = await t.tx
        .select({ trip: travelTrips, settlement: travelSettlements })
        .from(travelSettlements)
        .innerJoin(travelTrips, eq(travelTrips.id, travelSettlements.tripId))
        .where(
          and(
            eq(travelSettlements.orgId, orgId),
            eq(travelSettlements.recoveryRoute, 'salary'),
            eq(travelTrips.legalEntityId, run.legalEntityId),
            inArray(travelTrips.personId, personIds),
          ),
        );
      const ids = open.map((x) => x.trip.id);
      const payments = ids.length
        ? await t.tx.select().from(travelPayments).where(inArray(travelPayments.tripId, ids))
        : [];
      const held = ids.length
        ? await t.tx
            .select({ tripId: travelPayrollLinks.tripId, status: payrollRuns.status })
            .from(travelPayrollLinks)
            .innerJoin(payrollRuns, eq(payrollRuns.id, travelPayrollLinks.runId))
            .where(
              and(inArray(travelPayrollLinks.tripId, ids), ne(travelPayrollLinks.runId, run.id)),
            )
        : [];
      const blocked = new Set(held.filter((h) => h.status !== 'cancelled').map((h) => h.tripId));
      const take = open
        .filter((x) => x.trip.settledOn === null && !blocked.has(x.trip.id))
        .map((x) => {
          const owed = positionOf(
            x.settlement.balancePaise,
            payments.filter((p) => p.tripId === x.trip.id),
          ).outstandingPaise;
          return {
            tripId: x.trip.id,
            serial: x.trip.serial,
            personId: x.trip.personId,
            amount: owed < 0n ? -owed : 0n,
          };
        })
        .filter((x) => x.amount > 0n);
      // Only a compute commits to the trips it takes; a read answers what a compute would.
      if (purpose === 'compute') {
        await t.tx
          .delete(travelPayrollLinks)
          .where(and(eq(travelPayrollLinks.orgId, orgId), eq(travelPayrollLinks.runId, run.id)));
        for (const row of take) {
          await t.tx
            .insert(travelPayrollLinks)
            .values({
              orgId,
              tripId: row.tripId,
              runId: run.id,
              personId: row.personId,
              amountPaise: row.amount,
            })
            .onConflictDoUpdate({
              target: travelPayrollLinks.tripId,
              set: { runId: run.id, personId: row.personId, amountPaise: row.amount },
            });
        }
      }
      items(take);
      return out;
    },
  });

  registerRunPaidHook(async (s, event) => {
    const t = trustedSession(s);
    const orgId = t.actor.orgId;
    // 1. The trips this run carried. A person whose pay is held in this run has not been paid: the trip
    //    stays linked and waits for the run that releases the hold.
    const carried = await t.tx
      .select({ link: travelPayrollLinks, state: payrollRunPeople.state })
      .from(travelPayrollLinks)
      .innerJoin(travelTrips, eq(travelTrips.id, travelPayrollLinks.tripId))
      .leftJoin(
        payrollRunPeople,
        and(
          eq(payrollRunPeople.runId, travelPayrollLinks.runId),
          eq(payrollRunPeople.personId, travelTrips.personId),
        ),
      )
      .where(and(eq(travelPayrollLinks.orgId, orgId), eq(travelPayrollLinks.runId, event.runId)));
    for (const { link, state } of carried) {
      if (state === 'held') continue;
      await recoverWithRun(t, link.tripId, link.amountPaise, event);
    }
    // 2. The held pay this run releases: the trips that waited in the run where it was held are recovered now.
    const released = await t.tx
      .select({ heldRunId: heldRow.runId, personId: heldRow.personId })
      .from(payrollRunPeople)
      .innerJoin(heldRow, eq(heldRow.id, payrollRunPeople.releasesRowId))
      .where(
        and(
          eq(payrollRunPeople.orgId, orgId),
          eq(payrollRunPeople.runId, event.runId),
          paidReleaseWhere(payrollRunPeople),
        ),
      );
    for (const row of released) {
      const waiting = await t.tx
        .select({ link: travelPayrollLinks })
        .from(travelPayrollLinks)
        .where(
          and(
            eq(travelPayrollLinks.orgId, orgId),
            eq(travelPayrollLinks.runId, row.heldRunId),
            eq(travelPayrollLinks.personId, row.personId),
          ),
        );
      for (const { link } of waiting) await recoverWithRun(t, link.tripId, link.amountPaise, event);
    }
  });
}

/** The same table seen as the held row a later run releases. */
const heldRow = alias(payrollRunPeople, 'travel_held_row');

/** Counts what a paid run took (or carried) as recovered: one payment row, and the trip settles when it was the last of the balance. */
export async function recoverWithRun(
  t: ScopedSession,
  tripId: string,
  amount: bigint,
  event: RunMoveEvent,
): Promise<void> {
  const [trip] = await t.tx
    .select()
    .from(travelTrips)
    .where(eq(travelTrips.id, tripId))
    .for('update');
  const [settlement] = await t.tx
    .select()
    .from(travelSettlements)
    .where(eq(travelSettlements.tripId, tripId));
  if (!trip || !settlement || trip.settledOn) return;
  const existing = await t.tx
    .select()
    .from(travelPayments)
    .where(eq(travelPayments.tripId, tripId));
  const owed = positionOf(settlement.balancePaise, existing).outstandingPaise;
  // Never more than is still owed (a repayment may have come in meanwhile).
  const take = amount < -owed ? amount : -owed;
  if (take <= 0n) return;
  await t.tx.insert(travelPayments).values({
    orgId: t.actor.orgId,
    tripId,
    personId: trip.personId,
    legalEntityId: trip.legalEntityId,
    departmentId: trip.departmentId,
    kind: 'payroll',
    mode: 'salary',
    reference: `Payroll ${event.payDate}`,
    paidOn: event.payDate,
    amountPaise: take,
    recordedBy: null,
    payrollRunId: event.runId,
  });
  await t.audit({
    action: 'travel.settlement.payroll',
    entityType: AUDIT.payment,
    entityId: tripId,
    after: { amount: take.toString(), runId: event.runId },
  });
  await recordEvent(t, trip, {
    action: 'recovered_by_payroll',
    actorLabel: 'Payroll run',
    detail: { amount: take.toString(), paidOn: event.payDate },
  });
  if (
    positionOf(settlement.balancePaise, [...existing, { kind: 'payroll', amountPaise: take }])
      .outstandingPaise === 0n
  ) {
    await t.tx
      .update(travelTrips)
      .set({
        status: trip.status === 'cancelled' ? 'cancelled' : 'settled',
        settledOn: event.payDate,
      })
      .where(eq(travelTrips.id, tripId));
    await t.audit({ action: 'travel.trip.settle', entityType: AUDIT.trip, entityId: tripId });
    await recordEvent(t, trip, {
      action: 'settled',
      toStatus: trip.status === 'cancelled' ? 'cancelled' : 'settled',
      actorLabel: 'Payroll run',
    });
    await tellTraveller(t, trip, 'settled');
  }
}
