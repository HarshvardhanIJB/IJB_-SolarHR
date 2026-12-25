import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerClaimApprovals } from './approvals';
import { registerReaderSwitchApproval } from './reader/switch';
import { registerExpensePayrollSource } from './payroll';

let done = false;

/** Declares the approval entities and plugs into payroll (idempotent; runs when the package is imported). */
export function registerExpensesModule(): void {
  if (done) return;
  done = true;
  registerClaimApprovals();
  registerReaderSwitchApproval();
  registerExpensePayrollSource();
}
