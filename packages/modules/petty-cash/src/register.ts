import '@solarhr/module-org';
import '@solarhr/module-expenses';
import { registerPettyCashApprovals } from './approvals';

let done = false;

/** Declares the approval entities (idempotent; runs when the package is imported). */
export function registerPettyCashModule(): void {
  if (done) return;
  done = true;
  registerPettyCashApprovals();
}
