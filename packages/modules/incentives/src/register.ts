import '@solarhr/module-org';
import '@solarhr/module-people';
import '@solarhr/module-rules';
import './excel';
import { registerIncentiveApproverCheck } from './approver-check';
import { registerIncentivePayrollSource } from './payroll';
import { registerCycleApprovals } from './stages';

let done = false;

/** Declares the approval entities and plugs into payroll (idempotent; runs when the package is imported). */
export function registerIncentivesModule(): void {
  if (done) return;
  done = true;
  registerCycleApprovals();
  registerIncentiveApproverCheck();
  registerIncentivePayrollSource();
}
