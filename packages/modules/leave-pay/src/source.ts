import { and, eq, inArray, isNull, or } from '@solarhr/db/orm';
import { alias } from '@solarhr/db/pg-core';
import { leaveEncashments, payrollRunPeople, payrollRuns } from '@solarhr/db';
import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { openAmount } from '@solarhr/module-leave';
import {
  paidReleaseWhere,
  type PayrollInputItem,
  type PayrollInputSource,
  type RunHook,
} from '@solarhr/module-payroll-run';

/*
 * The pay line of an encashment. A regular run takes every approved encashment not already held by
 * another live run; it is marked paid when the run is paid. A person whose pay is held keeps theirs
 * until the run that releases the hold. Audit rows carry ids, never an amount.
 */

export const LEAVE_SOURCE_KEY = 'leave';
const DEFAULT_CATEGORY = 'other_allowances';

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
      .select({ row: leaveEncashments, holder: payrollRuns.status })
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
                or(
                  isNull(leaveEncashments.payRunId),
                  eq(leaveEncashments.payRunId, run.id),
                  eq(payrollRuns.status, 'cancelled'),
                ),
              ),
        ),
      );
    const rows = found.map((x) => x.row);
    if (!sealed && purpose === 'compute') {
      // Held by this run alone: whoever left the run gives up their rows.
      await t.tx
        .update(leaveEncashments)
        .set({ payRunId: null })
        .where(
          and(
            eq(leaveEncashments.orgId, orgId),
            eq(leaveEncashments.payRunId, run.id),
            eq(leaveEncashments.status, 'approved'),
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
      if (!row.amountEnc) continue;
      const items = out.get(row.personId) ?? [];
      items.push({
        code: `e${row.id.replace(/-/g, '').slice(0, 12)}`,
        label: `Leave paid instead of taken (${row.milliDays / 1000} days)`,
        kind: 'earning',
        amount: await openAmount(t, row.amountEnc),
        category: row.wageCategory ?? DEFAULT_CATEGORY,
        taxable: true,
      });
      out.set(row.personId, items);
    }
    return out;
  },
};

const heldRow = alias(payrollRunPeople, 'leave_held_row');

async function markPaid(t: ScopedSession, ids: string[], runId: string): Promise<void> {
  for (const id of ids) {
    await t.tx
      .update(leaveEncashments)
      .set({ status: 'paid', paidAt: new Date() })
      .where(and(eq(leaveEncashments.id, id), eq(leaveEncashments.status, 'approved')));
    await t.audit({
      action: 'leave.encashment.paid',
      entityType: 'leave.encashment',
      entityId: id,
      metadata: { runId },
    });
  }
}

export const markPaidByRun: RunHook = async (s, event) => {
  const t = trusted(s);
  const orgId = t.actor.orgId;
  const carried = await t.tx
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
        eq(leaveEncashments.orgId, orgId),
        eq(leaveEncashments.payRunId, event.runId),
        eq(leaveEncashments.status, 'approved'),
      ),
    );
  await markPaid(
    t,
    carried.filter((x) => x.state !== 'held').map((x) => x.id),
    event.runId,
  );
  // Held pay this run releases.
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
      .select({ id: leaveEncashments.id })
      .from(leaveEncashments)
      .where(
        and(
          eq(leaveEncashments.orgId, orgId),
          eq(leaveEncashments.payRunId, row.heldRunId),
          eq(leaveEncashments.personId, row.personId),
          eq(leaveEncashments.status, 'approved'),
        ),
      );
    await markPaid(
      t,
      waiting.map((x) => x.id),
      event.runId,
    );
  }
};
