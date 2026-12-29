import { and, eq, inArray, isNotNull, isNull, ne, or } from '@solarhr/db/orm';
import { alias } from '@solarhr/db/pg-core';
import {
  expenseClaims,
  expensePayments,
  expensePayrollLinks,
  payrollRunPeople,
  payrollRuns,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  paidReleaseWhere,
  paidTheMonth,
  registerPayrollInputSource,
  registerRunPaidHook,
  UNLOCKED_RUN_STATUSES,
  type PayrollInputItem,
  type RunMoveEvent,
} from '@solarhr/module-payroll-run';
import { PAYROLL_CATEGORY, PAYROLL_SOURCE_KEY, PAYROLL_SOURCE_LABEL, AUDIT } from './constants';
import { tellClaimant } from './notify';
import { trustedSession } from './person';
import { recordEvent } from './trail';

/*
 * Paid with salary (EXP-10). A run that pays a month (regular, or supplementary for someone the
 * regular run left out) asks this source, on every compute, for the approved claims of its people that were routed to salary; each claim arrives as its own line (the taxable
 * part and the non-taxable part separate, as policy said at approval). A claim is held by one run
 * at a time (the link is rewritten on every compute of that run) and becomes paid when that run is
 * paid. A claim that is not in the run's list when it is recomputed is released.
 */

export const itemCode = (claimId: string, part: 't' | 'n') =>
  `c${claimId.replace(/-/g, '').slice(0, 12)}_${part}`;

let registered = false;

export function registerExpensePayrollSource(): void {
  if (registered) return;
  registered = true;
  registerPayrollInputSource({
    key: PAYROLL_SOURCE_KEY,
    label: PAYROLL_SOURCE_LABEL,
    async heldElsewhere(s, { run, personIds }) {
      const t = trustedSession(s);
      const held = await t.tx
        .select({
          personId: expenseClaims.personId,
          runId: expensePayrollLinks.runId,
          serial: expenseClaims.serial,
        })
        .from(expensePayrollLinks)
        .innerJoin(expenseClaims, eq(expenseClaims.id, expensePayrollLinks.claimId))
        .innerJoin(payrollRuns, eq(payrollRuns.id, expensePayrollLinks.runId))
        .where(
          and(
            eq(expensePayrollLinks.orgId, t.actor.orgId),
            ne(expensePayrollLinks.runId, run.id),
            inArray(payrollRuns.status, [...UNLOCKED_RUN_STATUSES]),
            eq(expenseClaims.status, 'approved'),
            eq(expenseClaims.legalEntityId, run.legalEntityId),
            inArray(expenseClaims.personId, personIds),
          ),
        );
      return held.map(({ serial, ...h }) => ({ ...h, what: `Expense claim ${serial}` }));
    },
    async load(s, { run, people }) {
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
      if (!sealed) {
        // The claims this run may take: routed to salary, approved, this entity, not held by another live run.
        const candidates = await t.tx
          .select()
          .from(expenseClaims)
          .where(
            and(
              eq(expenseClaims.orgId, orgId),
              eq(expenseClaims.status, 'approved'),
              eq(expenseClaims.route, 'salary'),
              // A claim that settles a trip is the trip's business (its settlement), never a salary line.
              isNull(expenseClaims.tripId),
              // Policy may need the paper originals before payment: such a claim waits for them.
              or(
                eq(expenseClaims.originalsRequired, false),
                isNotNull(expenseClaims.originalsReceivedOn),
              ),
              eq(expenseClaims.legalEntityId, run.legalEntityId),
              inArray(expenseClaims.personId, personIds),
            ),
          );
        const held = candidates.length
          ? await t.tx
              .select({ claimId: expensePayrollLinks.claimId, status: payrollRuns.status })
              .from(expensePayrollLinks)
              .innerJoin(payrollRuns, eq(payrollRuns.id, expensePayrollLinks.runId))
              .where(
                and(
                  inArray(
                    expensePayrollLinks.claimId,
                    candidates.map((c) => c.id),
                  ),
                  ne(expensePayrollLinks.runId, run.id),
                ),
              )
          : [];
        const blocked = new Set(held.filter((h) => h.status !== 'cancelled').map((h) => h.claimId));
        await t.tx
          .delete(expensePayrollLinks)
          .where(and(eq(expensePayrollLinks.orgId, orgId), eq(expensePayrollLinks.runId, run.id)));
        const take = candidates.filter((c) => !blocked.has(c.id));
        for (const claim of take) {
          await t.tx
            .insert(expensePayrollLinks)
            .values({ orgId, claimId: claim.id, runId: run.id, personId: claim.personId })
            .onConflictDoUpdate({
              target: expensePayrollLinks.claimId,
              set: { runId: run.id, personId: claim.personId },
            });
        }
      }
      const linked = await t.tx
        .select({ claim: expenseClaims })
        .from(expensePayrollLinks)
        .innerJoin(expenseClaims, eq(expenseClaims.id, expensePayrollLinks.claimId))
        .where(and(eq(expensePayrollLinks.orgId, orgId), eq(expensePayrollLinks.runId, run.id)));
      for (const { claim } of linked) {
        const items: PayrollInputItem[] = out.get(claim.personId) ?? [];
        const taxable = claim.taxablePaise ?? 0n;
        const nonTaxable = claim.nonTaxablePaise ?? 0n;
        if (nonTaxable > 0n) {
          items.push({
            code: itemCode(claim.id, 'n'),
            label: `Expense claim ${claim.serial} (not taxable)`,
            kind: 'earning',
            amount: nonTaxable,
            category: PAYROLL_CATEGORY,
            taxable: false,
          });
        }
        if (taxable > 0n) {
          items.push({
            code: itemCode(claim.id, 't'),
            label: `Expense claim ${claim.serial} (taxable)`,
            kind: 'earning',
            amount: taxable,
            category: PAYROLL_CATEGORY,
            taxable: true,
          });
        }
        if (items.length > 0) out.set(claim.personId, items);
      }
      return out;
    },
  });

  registerRunPaidHook(async (s, event) => {
    const t = trustedSession(s);
    const orgId = t.actor.orgId;
    // 1. The claims this run carried. A person whose pay is held in this run has not been paid: their
    //    claim stays linked and waits (the claimant is told once), and is paid with the run that releases the hold.
    const carried = await t.tx
      .select({ claim: expenseClaims, state: payrollRunPeople.state })
      .from(expensePayrollLinks)
      .innerJoin(expenseClaims, eq(expenseClaims.id, expensePayrollLinks.claimId))
      .leftJoin(
        payrollRunPeople,
        and(
          eq(payrollRunPeople.runId, expensePayrollLinks.runId),
          eq(payrollRunPeople.personId, expenseClaims.personId),
        ),
      )
      .where(
        and(
          eq(expensePayrollLinks.orgId, orgId),
          eq(expensePayrollLinks.runId, event.runId),
          eq(expenseClaims.status, 'approved'),
        ),
      );
    for (const { claim, state } of carried) {
      // Left out of the run (or gone from it): no money went to them, so the claim is let go and
      // the next run offers it.
      if (state !== 'included' && state !== 'held') {
        await t.tx
          .delete(expensePayrollLinks)
          .where(
            and(
              eq(expensePayrollLinks.orgId, orgId),
              eq(expensePayrollLinks.claimId, claim.id),
              eq(expensePayrollLinks.runId, event.runId),
            ),
          );
        continue;
      }
      if (state === 'held') {
        await recordEvent(t, claim, {
          action: 'pay_held',
          actorLabel: 'Payroll run',
          detail: { payDate: event.payDate },
        });
        await tellClaimant(t, claim, 'pay_held');
        continue;
      }
      await payWithRun(t, claim, event);
    }
    // 2. The held pay this run releases: the claims that waited in the run where it was held are paid now.
    const released = await t.tx
      .select({ heldRunId: heldRow.runId, personId: heldRow.personId })
      .from(payrollRunPeople)
      .innerJoin(heldRow, eq(heldRow.id, payrollRunPeople.releasesRowId))
      .where(
        and(
          eq(payrollRunPeople.orgId, orgId),
          eq(payrollRunPeople.runId, event.runId),
          // Only a release this run paid (payroll-run's one definition, as its lock uses).
          paidReleaseWhere(payrollRunPeople),
        ),
      );
    for (const row of released) {
      const waiting = await t.tx
        .select({ claim: expenseClaims })
        .from(expensePayrollLinks)
        .innerJoin(expenseClaims, eq(expenseClaims.id, expensePayrollLinks.claimId))
        .where(
          and(
            eq(expensePayrollLinks.orgId, orgId),
            eq(expensePayrollLinks.runId, row.heldRunId),
            eq(expenseClaims.personId, row.personId),
            eq(expenseClaims.status, 'approved'),
          ),
        );
      for (const { claim } of waiting) await payWithRun(t, claim, event);
    }
  });
}

/** The same table seen as the held row a later run releases. */
const heldRow = alias(payrollRunPeople, 'expense_held_row');

/** Marks one claim paid by a payroll run (the run that paid the person, which is not always the run that carried the claim). */
async function payWithRun(
  t: ReturnType<typeof trustedSession>,
  claim: typeof expenseClaims.$inferSelect,
  event: RunMoveEvent,
): Promise<void> {
  const amount = claim.approvedPaise ?? 0n;
  const reference = `Payroll ${event.payDate}`;
  await t.tx.insert(expensePayments).values({
    orgId: t.actor.orgId,
    claimId: claim.id,
    personId: claim.personId,
    legalEntityId: claim.legalEntityId,
    departmentId: claim.departmentId,
    route: 'salary',
    mode: 'salary',
    reference,
    paidOn: event.payDate,
    amountPaise: amount,
    taxablePaise: claim.taxablePaise ?? 0n,
    nonTaxablePaise: claim.nonTaxablePaise ?? 0n,
    payrollRunId: event.runId,
  });
  await t.tx
    .update(expenseClaims)
    .set({
      status: 'paid',
      paidPaise: amount,
      paidOn: event.payDate,
      paidMode: 'salary',
      paidReference: reference,
    })
    .where(eq(expenseClaims.id, claim.id));
  await t.audit({
    action: 'expenses.claim.pay',
    entityType: AUDIT.claim,
    entityId: claim.id,
    after: { route: 'salary', paid: amount.toString(), runId: event.runId },
  });
  await recordEvent(t, claim, {
    action: 'paid',
    toStatus: 'paid',
    actorLabel: 'Payroll run',
    detail: { route: 'salary', reference, paid: amount.toString(), paidOn: event.payDate },
  });
  await tellClaimant(t, claim, 'paid_salary');
}

/**
 * Claims whose payroll run is locked or paid but whose person's pay was held in it: they wait for the
 * run that releases the held pay. Read from the run's own people rows, so nothing here knows how a hold works.
 */
export async function heldClaimIds(
  s: ScopedSession,
  claims: readonly { id: string; personId: string; status: string; route: string | null }[],
): Promise<Set<string>> {
  const candidates = claims.filter((c) => c.status === 'approved' && c.route === 'salary');
  if (candidates.length === 0) return new Set();
  const rows = await s.tx
    .select({ claimId: expensePayrollLinks.claimId })
    .from(expensePayrollLinks)
    .innerJoin(payrollRuns, eq(payrollRuns.id, expensePayrollLinks.runId))
    .innerJoin(
      payrollRunPeople,
      and(
        eq(payrollRunPeople.runId, expensePayrollLinks.runId),
        eq(payrollRunPeople.personId, expensePayrollLinks.personId),
      ),
    )
    .where(
      and(
        eq(expensePayrollLinks.orgId, s.actor.orgId),
        inArray(
          expensePayrollLinks.claimId,
          candidates.map((c) => c.id),
        ),
        inArray(payrollRuns.status, ['locked', 'paid']),
        eq(payrollRunPeople.state, 'held'),
      ),
    );
  return new Set(rows.map((r) => r.claimId));
}
