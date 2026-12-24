import '@solarhr/module-org';
import { registerLeaveSeams } from '@solarhr/module-leave';
import { registerPeriodCloseLock } from '@solarhr/module-period-close';
import './events';
import { registerTimesheetApproval } from './outcomes';

/*
 * Declares the approval entity and makes sure the seams timesheets read through are filled: leave
 * and holidays (leave module) and the period lock (period close). All idempotent.
 */
export function registerTimesheetsModule(): void {
  registerLeaveSeams();
  registerPeriodCloseLock();
  registerTimesheetApproval();
}
