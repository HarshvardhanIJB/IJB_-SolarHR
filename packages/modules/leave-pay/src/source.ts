import { and, eq, inArray, isNotNull, isNull, or } from '@solarhr/db/orm';
import { alias } from '@solarhr/db/pg-core';
import {
  leaveEncashments,
  payrollAdjustmentTypes,
  payrollRunPeople,
  payrollRuns,
} from '@solarhr/db';
import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { debitEncashment, openAmount, personFacts } from '@solarhr/module-leave';
import {
  paidReleaseWhere,
  type PayrollInputItem,
  type PayrollInputSource,
  type RunHook,
  type RunMoveEvent,
} from '@solarhr/module-payroll-run';

/*
 * The pay line of an encashment. A regular run takes every approved encashment not already held by
 * another live run, under its payroll catalogue entry (which says how it counts for wages and tax).
 * The days leave the balance when the run is locked and the encashment is paid when the run is paid.
 * A person whose pay is held keeps the days held until the run that releases the pay; one left out of
 * the run goes with a later one. A leaver is not paid here: the final settlement values the whole
 * balance. Audit rows carry ids, never an amount.
 */

export const LEAVE_SOURCE_KEY = 'leave';

const trusted = (s: ScopedSession) =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

export const leaveEncashmentSource: PayrollInputSource = {
  key: LEAVE_SOURCE_KEY,
  label: 'Leave paid instead of taken',
  async load(s, { run, people, purpose }) {
    const out = new Map<string, PayrollInputItem[]>();
    if (run.kind !== 'regular' || people.length === 0) return out;
    const t = trusted(s);
    const orgId = t.actor.orgId;
    const [state] = await t.tx
      .select({ status: payrollRuns.status })
      .from(payrollRuns)
      .where(eq(payrollRuns.id, run.id));
    const sealed = !!state && ['locked', 'paid'].includes(state.status);
    const personIds = people.map((x) => x.personId);
    const found = await t.tx
      .select({ row: leaveEncashments })
      .from(leaveEncashments)
      .leftJoin(payrollRuns, eq(payrollRuns.id, leaveEncashments.payRunId))
      .where(
        and(
          eq(leaveEncashments.orgId, orgId),
          inArray(leaveEncashments.personId, personIds),
          sealed
            ? eq(leaveEncashments.payRunId, run.id)
            : and(
                eq(leaveEncashments.status, 'approved'),
                isNull(leaveEncashments.debitedAt),
                or(
                  isNull(leaveEncashments.payRunId),
                  eq(leaveEncashments.payRunId, run.id),
                  eq(payrollRuns.status, 'cancelled'),
                ),
              ),
        ),
      );
    let rows = found.map((x) => x.row);
    const components = await t.tx
      .select()
      .from(payrollAdjustmentTypes)
      .where(
        and(eq(payrollAdjustmentTypes.orgId, orgId), eq(payrollAdjustmentTypes.kind, 'earning')),
      );
    const component = new Map(components.map((c) => [c.key, c]));
    if (!sealed) {
      // A catalogue entry that was switched off waits; so does a leaver, whose settlement values the days.
      const facts = await personFacts(t, personIds, run.periodTo);
      rows = rows.filter((r) => {
        const exit = facts.get(r.personId)?.exitDate;
        return component.get(r.componentKey)?.active === true && !(exit && exit <= run.periodTo);
      });
    }
    if (!sealed && purpose === 'compute') {
      // Claimed by this run alone: whoever is no longer in it gives up their rows.
      await t.tx
        .update(leaveEncashments)
        .set({ payRunId: null })
        .where(
          and(
            eq(leaveEncashments.orgId, orgId),
            eq(leaveEncashments.payRunId, run.id),
            eq(leaveEncashments.status, 'approved'),
            isNull(leaveEncashments.debitedAt),
          ),
        );
      if (rows.length > 0) {
        await t.tx
          .update(leaveEncashments)
          .set({ payRunId: run.id })
          .where(
            inArray(
              leaveEncashments.id,
              rows.map((r) => r.id),
            ),
          );
      }
    }
    for (const row of rows) {
      const entry = component.get(row.componentKey);
      if (!row.amountEnc || !entry?.category) continue;
      const items = out.get(row.personId) ?? [];
      items.push({
        code: `${entry.key}.${row.id.replace(/-/g, '').slice(0, 12)}`,
        label: `${entry.label} (${row.milliDays / 1000} days)`,
        kind: 'earning',
        amount: await openAmount(t, row.amountEnc),
        category: entry.category,
        taxable: entry.taxable,
      });
      out.set(row.personId, items);
    }
    return out;
  },
};

const heldRow = alias(payrollRunPeople, 'leave_held_row');

/** The encashments a run carries, with what it did with each person. */
async function carriedBy(t: ScopedSession, runId: string) {
  return t.tx
    .select({ id: leaveEncashments.id, state: payrollRunPeople.state })
    .from(leaveEncashments)
    .leftJoin(
      payrollRunPeople,
      and(
        eq(payrollRunPeople.runId, leaveEncashments.payRunId),
        eq(payrollRunPeople.personId, leaveEncashments.personId),
      ),
    )
    .where(
      and(
        eq(leaveEncashments.orgId, t.actor.orgId),
        eq(leaveEncashments.payRunId, runId),
        eq(leaveEncashments.status, 'approved'),
      ),
    );
}

/** The encashments of people whose held pay this run releases (they stay linked to the holding run). */
async function releasedBy(t: ScopedSession, event: RunMoveEvent): Promise<string[]> {
  const released = await t.tx
    .select({ heldRunId: heldRow.runId, personId: heldRow.personId })
    .from(payrollRunPeople)
    .innerJoin(heldRow, eq(heldRow.id, payrollRunPeople.releasesRowId))
    .where(
      and(
        eq(payrollRunPeople.orgId, t.actor.orgId),
        eq(payrollRunPeople.runId, event.runId),
        paidReleaseWhere(payrollRunPeople),
      ),
    );
  const out: string[] = [];
  for (const row of released) {
    const waiting = await t.tx
      .select({ id: leaveEncashments.id })
      .from(leaveEncashments)
      .where(
        and(
          eq(leaveEncashments.orgId, t.actor.orgId),
          eq(leaveEncashments.payRunId, row.heldRunId),
          eq(leaveEncashments.personId, row.personId),
          eq(leaveEncashments.status, 'approved'),
        ),
      );
    out.push(...waiting.map((x) => x.id));
  }
  return out;
}

export const debitOnLock: RunHook = async (s, event) => {
  const t = trusted(s);
  for (const row of await carriedBy(t, event.runId)) {
    if (row.state === 'included') await debitEncashment(t, row.id, s.actor.userId);
    else if (row.state !== 'held') {
      // Left out of the run: the days stay held and a later run takes them.
      await t.tx
        .update(leaveEncashments)
        .set({ payRunId: null })
        .where(and(eq(leaveEncashments.id, row.id), isNull(leaveEncashments.debitedAt)));
    }
  }
  for (const id of await releasedBy(t, event)) await debitEncashment(t, id, s.actor.userId);
};

export const markPaidByRun: RunHook = async (s, event) => {
  const t = trusted(s);
  const carried = await carriedBy(t, event.runId);
  const ids = [
    ...carried.filter((x) => x.state !== 'held').map((x) => x.id),
    ...(await releasedBy(t, event)),
  ];
  for (const id of ids) {
    const done = await t.tx
      .update(leaveEncashments)
      .set({ status: 'paid', paidAt: new Date() })
      .where(
        and(
          eq(leaveEncashments.id, id),
          eq(leaveEncashments.status, 'approved'),
          isNotNull(leaveEncashments.debitedAt),
        ),
      )
      .returning({ id: leaveEncashments.id });
    if (done.length === 0) continue;
    await t.audit({
      action: 'leave.encashment.paid',
      entityType: 'leave.encashment',
      entityId: id,
      metadata: { runId: event.runId },
    });
  }
};
