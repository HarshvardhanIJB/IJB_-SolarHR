import { registerRemovableFileOwner } from '@solarhr/core/documents';
import { registerApprovalReports } from './approvals-reports';
import { DELIVERY_OWNER_TYPE, OWNER_TYPE } from './constants';

let done = false;
/** Registers this package's own reports (idempotent; runs when the package is imported). */
export function registerReportsModule(): void {
  if (done) return;
  done = true;
  // Export files are temporary: core lets this module remove them.
  registerRemovableFileOwner('reports', OWNER_TYPE);
  registerRemovableFileOwner('reports', DELIVERY_OWNER_TYPE);
  registerApprovalReports();
}
