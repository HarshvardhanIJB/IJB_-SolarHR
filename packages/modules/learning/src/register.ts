import '@solarhr/module-org';
import '@solarhr/module-people';
// The notification events are declared when the module is loaded.
import './events';

let done = false;

/** Plugs the module into core (idempotent; runs when the package is imported). */
export function registerLearningModule(): void {
  if (done) return;
  done = true;
}
