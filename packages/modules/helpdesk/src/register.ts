import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerConfidentialBackupSource } from './backup';
import { registerCommitteeApproval } from './committee';
import { helpdeskEvents } from './events';

let done = false;

/** Declares the approval entity, the notification events and the backup's source of confidential files (idempotent; runs when the package is imported). */
export function registerHelpdeskModule(): void {
  if (done) return;
  done = true;
  registerCommitteeApproval();
  registerConfidentialBackupSource();
  void helpdeskEvents;
}
