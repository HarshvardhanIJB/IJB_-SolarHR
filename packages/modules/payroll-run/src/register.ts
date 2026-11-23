import { registerAdjustmentApproval } from './adjustments';
import { registerHoldApproval } from './holds';
import { registerStageApprovals } from './stages';

let done = false;

/**
 * Declares everything this package plugs into the approval engine: the two stage approvals
 * (verification, approval), one-off adjustments and holds. Idempotent; runs when the package is
 * imported, which is what both the web app and the worker do.
 */
export function registerPayrollRunModule(): void {
  if (done) return;
  done = true;
  registerStageApprovals();
  registerAdjustmentApproval();
  registerHoldApproval();
}
