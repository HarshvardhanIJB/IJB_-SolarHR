import '@solarhr/module-compensation';
import '@solarhr/module-leave';
import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerMigrationApproval } from './staging';

let done = false;
/** Declares the approval entity of a migration file (idempotent; runs when the package is imported). */
export function registerMigrationModule(): void {
  if (done) return;
  done = true;
  registerMigrationApproval();
}
