import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerJournalExtras } from '@solarhr/module-payroll-outputs';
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
