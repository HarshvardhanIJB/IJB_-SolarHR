import { registerDutyApprovedHook } from '@solarhr/module-attendance';
import { registerClassStarts } from '@solarhr/module-people';
import { registerAdjustmentApproval } from './adjustments';
import { classStarts } from './class-starts';
import { registerCloseApprovals } from './close';
import { registerPeriodCloseLock } from './lock';
import { registerOvertimeApproval, reworkOvertimeFor } from './overtime';

let done = false;

/**
 * Declares everything this package plugs into the others: its approval entities and the period
 * lock (so no punch, correction, leave or recompute can change a closed day). Idempotent; runs when
 * the package is imported, which is what both the web app and the worker do.
 */
export function registerPeriodCloseModule(): void {
  registerPeriodCloseLock();
  registerDutyApprovedHook(reworkOvertimeFor);
  if (done) return;
  done = true;
  registerCloseApprovals();
  registerOvertimeApproval();
  registerAdjustmentApproval();
  registerClassStarts(classStarts);
}
