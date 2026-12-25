import { overtimeNotUsed, registerOpenOvertimeCheck } from '@solarhr/core';
import { registerPackGate } from '@solarhr/module-rules';
import { registerAdjustmentApproval } from './adjustments';
import { registerCloseApprovals } from './close';
import { OVERTIME_PACK } from './constants';
import { registerPeriodCloseLock } from './lock';
import { openOvertime, registerOvertimeApproval } from './overtime';

let done = false;

/**
 * Declares everything this package plugs into the others: its approval entities and the period
 * lock (so no punch, correction, leave or recompute can change a closed day). Idempotent; runs when
 * the package is imported, which is what both the web app and the worker do.
 */
export function registerPeriodCloseModule(): void {
  registerPeriodCloseLock();
  if (done) return;
  done = true;
  registerCloseApprovals();
  registerOvertimeApproval();
  registerOpenOvertimeCheck(openOvertime);
  registerPackGate(OVERTIME_PACK, async (s) =>
    (await overtimeNotUsed(s.tx, s.actor.orgId)) ? 'errors.rules.overtimeSwitchedOff' : null,
  );
  registerAdjustmentApproval();
}
