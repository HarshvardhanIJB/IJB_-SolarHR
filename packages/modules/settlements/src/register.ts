import '@solarhr/module-org';
import '@solarhr/module-people';
import { and, between, eq, or } from '@solarhr/db/orm';
import { settlements } from '@solarhr/db';
import { registerJournalExtras, registerSettlementRows } from '@solarhr/module-payroll-outputs';
import { registerSettlementApprovals } from './approvals';
import { accrualTotal } from './gratuity';
import { registerSettlementPayroll } from './payroll';

let done = false;

/** Declares the approval entities, the payroll sources and hooks and the journal entries (idempotent; runs on import). */
export function registerSettlementsModule(): void {
  if (done) return;
  done = true;
  registerSettlementApprovals();
  registerSettlementPayroll();
  // Whose final settlement a run carries, for a company that posts settlements on their own.
  registerSettlementRows(async (s, run) => {
    const rows = await s.tx
      .select({
        settlementId: settlements.id,
        personId: settlements.personId,
        paidRunId: settlements.paidRunId,
      })
      .from(settlements)
      .where(
        and(
          eq(settlements.orgId, s.actor.orgId),
          eq(settlements.legalEntityId, run.legalEntityId),
          or(
            eq(settlements.paidRunId, run.id),
            and(
              eq(settlements.status, 'approved'),
              eq(settlements.onHold, false),
              between(settlements.lastWorkingDay, run.periodFrom, run.periodTo),
            ),
          ),
        ),
      );
    return rows.map((r) => ({
      settlementId: r.settlementId,
      personId: r.personId,
      paid: r.paidRunId === run.id,
    }));
  });
  // The month's gratuity provision in the regular payroll journal of the legal entity.
  registerJournalExtras({
    key: 'gratuity',
    async load(s, run) {
      if (run.kind !== 'regular') return [];
      const total = await accrualTotal(s, {
        legalEntityId: run.legalEntityId,
        month: run.periodFrom,
      });
      if (!total) return [];
      return [
        {
          key: 'provision:gratuity',
          label: 'Gratuity provision (expense)',
          side: 'debit',
          amount: total,
        },
        {
          key: 'provision_payable:gratuity',
          label: 'Gratuity provision (liability)',
          side: 'credit',
          amount: total,
        },
      ];
    },
  });
}
