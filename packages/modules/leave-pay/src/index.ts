import { registerEncashmentValuer } from '@solarhr/module-leave';
import {
  registerPayrollInputSource,
  registerRunLockedHook,
  registerRunPaidHook,
} from '@solarhr/module-payroll-run';
import { debitOnLock, leaveEncashmentSource, markPaidByRun } from './source';
import { valueByPay } from './value';

/*
 * Joins leave to payroll. The leave module cannot import payroll (payroll reads leave), so this
 * small package registers both directions: how days are valued, and the pay line a run carries.
 * The web app and the worker call it once at start.
 */

export { debitOnLock, leaveEncashmentSource, LEAVE_SOURCE_KEY, markPaidByRun } from './source';
export { valueByPay } from './value';

let registered = false;

export function registerLeavePayroll(): void {
  // The valuer is set each time: a test may have replaced it.
  registerEncashmentValuer(valueByPay);
  if (registered) return;
  registered = true;
  registerPayrollInputSource(leaveEncashmentSource);
  registerRunLockedHook(debitOnLock);
  registerRunPaidHook(markPaidByRun);
}
