import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerEncashmentApproval } from './encashment';
import { registerPostingApproval } from './postings';
import { registerYearStartApproval } from './settings';
import { registerTypeChangeApproval } from './type-changes';
import { registerAdjustmentApproval } from './ledger';
import { registerCalendarApproval } from './holidays';
import { registerRequestApprovals } from './requests';
import { registerLeaveSeams } from './seams';
import { holidayImportSpec } from './holidays-excel';
import { registerYearEndApproval } from './year-end';

/** Declares the approval entities and the attendance seams of this module (idempotent). */
export function registerLeaveModule(): void {
  registerRequestApprovals();
  registerAdjustmentApproval();
  registerYearEndApproval();
  registerEncashmentApproval();
  registerTypeChangeApproval();
  registerYearStartApproval();
  registerPostingApproval();
  registerCalendarApproval();
  registerLeaveSeams();
  void holidayImportSpec;
}
