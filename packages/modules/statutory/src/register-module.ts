import './events';
import { registerChallanApprovals } from './challans';

let done = false;

/**
 * Declares everything this package plugs into the platform: the challan confirmation approval, the
 * owner of proof documents and the notification event of a reminder. Idempotent; runs when the
 * package is imported (the web app and the worker both do).
 */
export function registerStatutoryModule(): void {
  if (done) return;
  done = true;
  registerChallanApprovals();
}
