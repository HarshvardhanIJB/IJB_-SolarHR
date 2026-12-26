import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerModuleCompletedOwner } from '@solarhr/core/documents';
import { BILL_OWNER_TYPE } from './constants';
import { registerClaimApprovals } from './approvals';
import { registerReaderSwitchApproval } from './reader/switch';
import { registerExpensePayrollSource } from './payroll';

let done = false;

/** Declares the approval entities and plugs into payroll (idempotent; runs when the package is imported). */
export function registerExpensesModule(): void {
  if (done) return;
  done = true;
  registerClaimApprovals();
  // A bill's file is captured and its location blanked as it arrives: only this module finishes it.
  registerModuleCompletedOwner(BILL_OWNER_TYPE);
  registerReaderSwitchApproval();
  registerExpensePayrollSource();
}
