import '@solarhr/module-org';
import { registerHolidayWorkApproval } from './holiday-work';
import { registerRegularisationApproval } from './regularisation';

/** Declares the approval entities of this module with the engine (idempotent). */
export function registerAttendanceApprovals(): void {
  registerRegularisationApproval();
  registerHolidayWorkApproval();
}
