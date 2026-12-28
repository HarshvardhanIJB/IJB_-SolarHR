import '@solarhr/module-org';
import { registerModuleCompletedOwner } from '@solarhr/core/documents';
import { registerBillDuplicateSource } from '@solarhr/module-expenses';
import { BILL_OWNER_TYPE } from './constants';
import { registerPettyCashApprovals } from './approvals';
import { vouchersForClaim } from './duplicate';

let done = false;

/** Declares the approval entities (idempotent; runs when the package is imported). */
export function registerPettyCashModule(): void {
  if (done) return;
  done = true;
  registerPettyCashApprovals();
  registerModuleCompletedOwner(BILL_OWNER_TYPE);
  registerBillDuplicateSource(vouchersForClaim);
}
