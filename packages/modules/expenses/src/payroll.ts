import { and, eq, inArray, isNotNull, ne, or } from '@solarhr/db/orm';
import { expenseClaims, expensePayments, expensePayrollLinks, payrollRuns } from '@solarhr/db';
import {
  registerPayrollInputSource,
  registerRunPaidHook,
  type PayrollInputItem,
} from '@solarhr/module-payroll-run';
import { PAYROLL_CATEGORY, PAYROLL_SOURCE_KEY, PAYROLL_SOURCE_LABEL, AUDIT } from './constants';
import { tellClaimant } from './notify';
import { trustedSession } from './person';
import { recordEvent } from './trail';

/*
 * Paid with salary (EXP-10). The payroll run asks this source, on every compute, for the approved
 * claims of its people that were routed to salary; each claim arrives as its own line (the taxable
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
    async load(s, { run, people }) {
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
    const claims = await t.tx
      .select({ claim: expenseClaims })
      .from(expensePayrollLinks)
      .innerJoin(expenseClaims, eq(expenseClaims.id, expensePayrollLinks.claimId))
      .where(
        and(
          eq(expensePayrollLinks.orgId, t.actor.orgId),
          eq(expensePayrollLinks.runId, event.runId),
          eq(expenseClaims.status, 'approved'),
        ),
      );
    for (const { claim } of claims) {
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
      await tellClaimant(t, claim, 'was paid with salary');
    }
  });
}
