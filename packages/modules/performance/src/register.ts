import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerGoalChangeApproval } from './approvals';

let done = false;

/** Declares the approval entity of a goal change (idempotent; runs when the package is imported). */
export function registerPerformanceModule(): void {
  if (done) return;
  done = true;
  registerGoalChangeApproval();
}
