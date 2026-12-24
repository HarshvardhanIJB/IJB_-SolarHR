import '@solarhr/module-joining';
import '@solarhr/module-org';
import { registerAwardApproval } from './approvals';

let done = false;

/** Declares what the engine needs to know of this module (idempotent; runs on import). */
export function registerEngagementModule(): void {
  if (done) return;
  done = true;
  registerAwardApproval();
}
