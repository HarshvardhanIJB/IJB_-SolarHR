import { and, eq, inArray, isNull, lt, ne, notInArray } from '@solarhr/db/orm';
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
  registerCarriedNamer,
  paidTheMonth,
  registerCarriedOwedCheck,
  registerPayrollInputSource,
  registerRunPaidHook,
  runPeopleLocked,
  UNLOCKED_RUN_STATUSES,
  type LockedPerson,
  type PayrollInputItem,
} from '@solarhr/module-payroll-run';
import {
  AUDIT,
  PAYROLL_RECOVERY_TYPE,
  PAYROLL_SOURCE_KEY,
  PAYROLL_SOURCE_LABEL,
} from './constants';
import { positionOf } from './pure';
import { recordEvent } from './trail';
import { voucherNumber } from './vouchers';
import { tellTraveller } from './notify';

/*
 * Recovery from salary (EXP-06). A settled trip whose balance is owed by the traveller can be recovered
 * through payroll: a run that pays a month (regular, or supplementary for someone the regular run left
 * out) asks this source, on every compute, for what is still owed by its people whose settlement says "recover from salary", and each arrives as a recovery line. The run may
 * not take all of it (net pay, or the wage-payment cap on deductions); what it cannot take, payroll
 * itself carries to the person's next run. So when a run is paid, only what its lines actually took
 * counts as recovered, what it carries is noted, and this source offers only what is owed beyond that.
 * The trip is settled when what was taken and repaid adds up to the balance, not before. A trip is held
 * by one unpaid run at a time. A person whose pay is held has not been paid: their row counts when a
 * later run releases it.
 */

export const itemCode = (tripId: string) => `t${tripId.replace(/-/g, '').slice(0, 12)}_r`;

/** The code of a trip's recovery as the engine carries it forward. */
const carriedCode = (tripId: string) => `src.${PAYROLL_SOURCE_KEY}.${itemCode(tripId)}`;

interface Offer {
  tripId: string;
  serial: string | null;
  personId: string;
  amount: bigint;
}

let registered = false;

export function registerTravelPayrollSource(): void {
  if (registered) return;
  registered = true;
  registerPayrollInputSource({
    key: PAYROLL_SOURCE_KEY,
    label: PAYROLL_SOURCE_LABEL,
    async heldElsewhere(s, { run, personIds }) {
      const t = trustedSession(s);
      const held = await t.tx
        .select({
          personId: travelPayrollLinks.personId,
          runId: travelPayrollLinks.runId,
          serial: travelTrips.serial,
        })
        .from(travelPayrollLinks)
        .innerJoin(travelTrips, eq(travelTrips.id, travelPayrollLinks.tripId))
        .innerJoin(payrollRuns, eq(payrollRuns.id, travelPayrollLinks.runId))
        .where(
          and(
            eq(travelPayrollLinks.orgId, t.actor.orgId),
            ne(travelPayrollLinks.runId, run.id),
            eq(travelPayrollLinks.done, false),
            inArray(payrollRuns.status, [...UNLOCKED_RUN_STATUSES]),
            eq(travelTrips.legalEntityId, run.legalEntityId),
            inArray(travelPayrollLinks.personId, personIds),
          ),
        );
      return held.map(({ serial, ...h }) => ({ ...h, what: recoveryLabel(serial) }));
    },
    async load(s, { run, people, purpose }) {
      const out = new Map<string, PayrollInputItem[]>();
      // Asked with nobody left in the run too: that is when this run's links must go.
      if (run.kind === 'off_cycle') return out;
      const t = trustedSession(s);
      const orgId = t.actor.orgId;
      const [state] = await t.tx
        .select({ status: payrollRuns.status })
        .from(payrollRuns)
        .where(eq(payrollRuns.id, run.id));
      const sealed = state && ['locked', 'paid'].includes(state.status);
      const personIds = await paidTheMonth(t, run, people);
      const items = (rows: Offer[]) => {
        for (const row of rows) {
          const list = out.get(row.personId) ?? [];
          list.push({
            code: itemCode(row.tripId),
            label: recoveryLabel(row.serial),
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
      // not held by another run that is still to be paid.
      const open = await t.tx
        .select({ trip: travelTrips, settlement: travelSettlements })
        .from(travelSettlements)
        .innerJoin(travelTrips, eq(travelTrips.id, travelSettlements.tripId))
        .where(
          and(
            eq(travelSettlements.orgId, orgId),
            eq(travelSettlements.recoveryRoute, 'salary'),
            eq(travelTrips.legalEntityId, run.legalEntityId),
            isNull(travelTrips.settledOn),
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
              and(
                inArray(travelPayrollLinks.tripId, ids),
                ne(travelPayrollLinks.runId, run.id),
                eq(travelPayrollLinks.done, false),
              ),
            )
        : [];
      const blocked = new Set(held.filter((h) => h.status !== 'cancelled').map((h) => h.tripId));
      const abandoned = held.filter((h) => h.status === 'cancelled').map((h) => h.tripId);
      const take = open
        .filter((x) => !blocked.has(x.trip.id))
        .map((x): Offer => {
          const owed = -positionOf(
            x.settlement.balancePaise,
            payments.filter((p) => p.tripId === x.trip.id),
          ).outstandingPaise;
          return {
            tripId: x.trip.id,
            serial: x.trip.serial,
            personId: x.trip.personId,
            // What payroll already carries comes back by itself.
            amount: owed - x.settlement.payrollCarriedPaise,
          };
        })
        .filter((x) => x.amount > 0n);
      // Only a compute commits to the trips it takes; a read answers what a compute would.
      if (purpose !== 'compute') {
        items(take);
        return out;
      }
      await t.tx
        .delete(travelPayrollLinks)
        .where(and(eq(travelPayrollLinks.orgId, orgId), eq(travelPayrollLinks.runId, run.id)));
      // A cancelled run holds nothing.
      if (abandoned.length)
        await t.tx
          .delete(travelPayrollLinks)
          .where(
            and(
              inArray(travelPayrollLinks.tripId, abandoned),
              eq(travelPayrollLinks.done, false),
              ne(travelPayrollLinks.runId, run.id),
            ),
          );
      const mine: Offer[] = [];
      for (const row of take) {
        // One open link per trip (the database says so): of two runs computing at once, one offers it.
        const taken = await t.tx
          .insert(travelPayrollLinks)
          .values({
            orgId,
            tripId: row.tripId,
            runId: run.id,
            personId: row.personId,
            amountPaise: row.amount,
          })
          .onConflictDoNothing()
          .returning({ id: travelPayrollLinks.id });
        if (taken.length > 0) mine.push(row);
      }
      items(mine);
      return out;
    },
  });

  registerRunPaidHook(async (s, event) => {
    await countPaidRun(trustedSession(s), event.runId, event.payDate);
    await letGoOfLeftOut(trustedSession(s), event.runId);
  });

  // What a paid run carried is taken again only while it is still owed through salary: not once it was
  // repaid, or once finance takes it as a repayment instead.
  registerCarriedOwedCheck(async (s, codes) => {
    const trips = await carriedTrips(s, codes);
    return new Set(trips.filter((c) => !c.bySalary || c.owedPaise <= 0n).map((c) => c.code));
  });
  registerCarriedNamer(async (s, codes) => {
    const trips = await carriedTrips(s, codes);
    return new Map(trips.map((c) => [c.code, recoveryLabel(c.serial)]));
  });
}

/**
 * A trip linked to someone this paid run left out: nothing was taken from them, so the link goes and
 * a later run takes the trip. A held person's link stays for the run that releases the pay.
 */
async function letGoOfLeftOut(t: ScopedSession, runId: string): Promise<void> {
  const rows = await t.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.runId, runId), ne(payrollRunPeople.state, 'excluded')));
  const paidOrHeld = rows.map((r) => r.personId);
  await t.tx
    .delete(travelPayrollLinks)
    .where(
      and(
        eq(travelPayrollLinks.orgId, t.actor.orgId),
        eq(travelPayrollLinks.runId, runId),
        eq(travelPayrollLinks.done, false),
        notInArray(travelPayrollLinks.personId, paidOrHeld),
      ),
    );
}

const recoveryLabel = (serial: string | null) => `Travel advance recovery ${serial ?? ''}`.trim();

/** The trips that carried codes of this source stand for: what each traveller still owes, and how. */
async function carriedTrips(s: ScopedSession, codes: readonly string[]) {
  const asked = new Set(codes.filter((c) => c.startsWith(`src.${PAYROLL_SOURCE_KEY}.`)));
  if (asked.size === 0) return [];
  const t = trustedSession(s);
  const rows = await t.tx
    .select({ trip: travelTrips, settlement: travelSettlements })
    .from(travelSettlements)
    .innerJoin(travelTrips, eq(travelTrips.id, travelSettlements.tripId))
    .where(and(eq(travelSettlements.orgId, t.actor.orgId), lt(travelSettlements.balancePaise, 0n)));
  const found = rows.filter((r) => asked.has(carriedCode(r.trip.id)));
  const ids = found.map((r) => r.trip.id);
  const payments = ids.length
    ? await t.tx.select().from(travelPayments).where(inArray(travelPayments.tripId, ids))
    : [];
  return found.map((r) => ({
    code: carriedCode(r.trip.id),
    serial: r.trip.serial,
    bySalary: r.settlement.recoveryRoute === 'salary',
    owedPaise: -positionOf(
      r.settlement.balancePaise,
      payments.filter((p) => p.tripId === r.trip.id),
    ).outstandingPaise,
  }));
}

/**
 * Counts every deduction of this source in a run that was paid. Payroll carries what it could not take
 * into the person's next run by itself, in whichever legal entity pays them then, and knows nothing of
 * what finance decided since: so this looks at every trip its traveller owes money on, whatever way it
 * is being recovered now, whatever entity it belongs to, settled or not. What was taken is recorded even
 * when it is more than was owed (it then shows as a refund due).
 */
export async function countPaidRun(
  t: ScopedSession,
  runId: string,
  payDate: string,
): Promise<void> {
  const owing = await t.tx
    .select({
      id: travelTrips.id,
      personId: travelTrips.personId,
      carriedPaise: travelSettlements.payrollCarriedPaise,
    })
    .from(travelSettlements)
    .innerJoin(travelTrips, eq(travelTrips.id, travelSettlements.tripId))
    .where(and(eq(travelSettlements.orgId, t.actor.orgId), lt(travelSettlements.balancePaise, 0n)));
  if (owing.length === 0) return;
  const [run] = await t.tx
    .select({ kind: payrollRuns.kind })
    .from(payrollRuns)
    .where(eq(payrollRuns.id, runId));
  const cache = new Map<string, LockedPerson[]>();
  const peopleOf = async (id: string) => {
    const known = cache.get(id);
    if (known) return known;
    const rows = await runPeopleLocked(t, { runId: id });
    cache.set(id, rows);
    return rows;
  };
  for (const person of await peopleOf(runId)) {
    const mine = owing.filter((x) => x.personId === person.personId);
    if (mine.length === 0) continue;
    // What this run paid the person: the held row it releases (older, so first), then their own.
    const paid: { runId: string; row: LockedPerson }[] = [];
    if (person.releasedFrom) {
      const heldRunId = person.releasedFrom.runId;
      const row = (await peopleOf(heldRunId)).find((x) => x.personId === person.personId);
      if (row) paid.push({ runId: heldRunId, row });
    }
    if (person.state === 'included') paid.push({ runId, row: person });
    // A run that pays a month takes up what was carried: what it neither took nor carried on, payroll
    // has let go. A supplementary run does so for the people it pays the month to.
    if (
      run?.kind !== 'off_cycle' &&
      person.state === 'included' &&
      person.mode === 'full' &&
      !person.releasedFrom &&
      !person.afterExit
    ) {
      for (const trip of mine) {
        const code = carriedCode(trip.id);
        const still =
          person.lines.some((l) => l.code.endsWith(`.${code}`)) ||
          person.carryForwards.some((c) => c.code === code);
        if (trip.carriedPaise > 0n && !still)
          await t.tx
            .update(travelSettlements)
            .set({ payrollCarriedPaise: 0n })
            .where(eq(travelSettlements.tripId, trip.id));
      }
    }
    for (const { runId: of, row } of paid) {
      for (const trip of mine) {
        const code = carriedCode(trip.id);
        const lines = row.lines.filter(
          (l) => l.code === `recovery.${code}` || l.code === `carried.${code}`,
        );
        const carried = row.carryForwards.filter((c) => c.code === code);
        // A payment after exit carries nothing forward, so nothing of it waits in payroll either.
        if (lines.length === 0 && carried.length === 0 && !row.afterExit) continue;
        await recoverWithRun(t, trip.id, {
          takenPaise: lines.reduce((acc, l) => acc + BigInt(l.amount), 0n),
          carriedPaise: row.afterExit ? 0n : carried.reduce((a, c) => a + BigInt(c.amount), 0n),
          runId: of,
          payDate,
        });
      }
    }
  }
}

/**
 * Counts what one paid run took for a trip (one payment row per run), notes what payroll carries on,
 * and settles the trip when nothing is left. More than was owed is recorded as it happened.
 */
export async function recoverWithRun(
  t: ScopedSession,
  tripId: string,
  input: { takenPaise: bigint; carriedPaise: bigint; runId: string; payDate: string },
): Promise<void> {
  const [trip] = await t.tx
    .select()
    .from(travelTrips)
    .where(eq(travelTrips.id, tripId))
    .for('update');
  const [settlement] = await t.tx
    .select()
    .from(travelSettlements)
    .where(eq(travelSettlements.tripId, tripId))
    .for('update');
  if (!trip || !settlement) return;
  const existing = await t.tx
    .select()
    .from(travelPayments)
    .where(eq(travelPayments.tripId, tripId));
  if (existing.some((p) => p.kind === 'payroll' && p.payrollRunId === input.runId)) return;
  const take = input.takenPaise > 0n ? input.takenPaise : 0n;
  const carried = input.carriedPaise > 0n ? input.carriedPaise : 0n;
  const left = -positionOf(settlement.balancePaise, existing).outstandingPaise - take;
  if (take > 0n) {
    await t.tx.insert(travelPayments).values({
      orgId: t.actor.orgId,
      tripId,
      personId: trip.personId,
      legalEntityId: trip.legalEntityId,
      departmentId: trip.departmentId,
      kind: 'payroll',
      mode: 'salary',
      reference: `Payroll ${input.payDate}`,
      paidOn: input.payDate,
      amountPaise: take,
      recordedBy: null,
      payrollRunId: input.runId,
      voucherNumber: await voucherNumber(t, trip, 'payroll'),
    });
  }
  await t.tx
    .update(travelSettlements)
    .set({ payrollCarriedPaise: carried })
    .where(eq(travelSettlements.id, settlement.id));
  await t.tx
    .update(travelPayrollLinks)
    .set({ done: true })
    .where(and(eq(travelPayrollLinks.tripId, tripId), eq(travelPayrollLinks.runId, input.runId)));
  await t.audit({
    action: 'travel.settlement.payroll',
    entityType: AUDIT.payment,
    entityId: tripId,
    after: { amount: take.toString(), carried: carried.toString(), runId: input.runId },
  });
  if (take > 0n || carried > 0n) {
    await recordEvent(t, trip, {
      action: take > 0n ? 'recovered_by_payroll' : 'recovery_carried',
      actorLabel: 'Payroll run',
      detail: { amount: take > 0n ? take.toString() : carried.toString(), paidOn: input.payDate },
    });
  }
  if (take > 0n && left < 0n) {
    // Payroll took more than was owed: shown to everyone, and paid back like any balance.
    await recordEvent(t, trip, {
      action: 'refund_due',
      actorLabel: 'Payroll run',
      detail: { amount: (-left).toString() },
    });
    await tellTraveller(t, trip, 'refund_due');
  }
  if (left === 0n && !trip.settledOn) {
    const status = trip.status === 'cancelled' ? 'cancelled' : 'settled';
    await t.tx
      .update(travelTrips)
      .set({ status, settledOn: input.payDate })
      .where(eq(travelTrips.id, tripId));
    await t.audit({ action: 'travel.trip.settle', entityType: AUDIT.trip, entityId: tripId });
    await recordEvent(t, trip, { action: 'settled', toStatus: status, actorLabel: 'Payroll run' });
    await tellTraveller(t, trip, 'settled');
  }
}
