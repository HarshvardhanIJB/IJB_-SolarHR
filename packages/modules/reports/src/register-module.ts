import { registerApprovalReports } from './approvals-reports';

let done = false;
/** Registers this package's own reports (idempotent; runs when the package is imported). */
export function registerReportsModule(): void {
  if (done) return;
  done = true;
  registerApprovalReports();
}
