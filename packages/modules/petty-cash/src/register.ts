import '@solarhr/module-org';
import { registerBillDuplicateSource } from '@solarhr/module-expenses';
import { registerPettyCashApprovals } from './approvals';
import { vouchersForClaim } from './duplicate';

let done = false;

/** Declares the approval entities (idempotent; runs when the package is imported). */
export function registerPettyCashModule(): void {
  if (done) return;
  done = true;
  registerPettyCashApprovals();
  registerBillDuplicateSource(vouchersForClaim);
}
