import '@solarhr/module-expenses';
import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerTripApprovals } from './approvals';
import { registerTravelPayrollSource } from './payroll';

let done = false;

/** Declares the approval entity and plugs into payroll (idempotent; runs when the package is imported). */
export function registerTravelModule(): void {
  if (done) return;
  done = true;
  registerTripApprovals();
  registerTravelPayrollSource();
}
