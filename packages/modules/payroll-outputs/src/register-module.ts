import './events';
import { registerBankApprovals } from './bank';
import { registerLayoutApprovals } from './document-layouts';
import { registerOutputHooks } from './outputs';

let done = false;

/**
 * Declares everything this package plugs into the platform: the bank file release approval, the
 * notification event of a ready payslip and the hooks that follow a run when it is locked and paid.
 * Idempotent; runs when the package is imported (the web app and the worker both do).
 */
export function registerPayrollOutputsModule(): void {
  if (done) return;
  done = true;
  registerBankApprovals();
  registerLayoutApprovals();
  registerOutputHooks();
}
