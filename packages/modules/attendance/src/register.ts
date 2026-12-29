import '@solarhr/module-org';
import { registerDeviceImportApproval } from './device-confirm';
import { registerDeviceRuleApproval } from './device-settings';
import { registerDutyApproval } from './duty';
import { registerHolidayWorkApproval } from './holiday-work';
import { registerRegularisationApproval } from './regularisation';
import { registerLocationRetentionApproval } from './retention';

/** Declares the approval entities of this module with the engine (idempotent). */
export function registerAttendanceApprovals(): void {
  registerRegularisationApproval();
  registerHolidayWorkApproval();
  registerDutyApproval();
  registerLocationRetentionApproval();
  registerDeviceImportApproval();
  registerDeviceRuleApproval();
}
