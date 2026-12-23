import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerCommitteeApproval } from './committee';
import { helpdeskEvents } from './events';

let done = false;

/** Declares the approval entity and the notification events (idempotent; runs when the package is imported). */
export function registerHelpdeskModule(): void {
  if (done) return;
  done = true;
  registerCommitteeApproval();
  void helpdeskEvents;
}
