import './events';
import { registerAttendanceBridge } from './attendance-bridge';
import { registerChallanApprovals } from './challans';

let done = false;

/**
 * Declares everything this package plugs into the platform: the challan confirmation approval, the
 * owner of proof documents, the notification event of a reminder and what attendance needs from the
 * leave and period-close modules. Idempotent; runs when the
 * package is imported (the web app and the worker both do).
 */
export function registerStatutoryModule(): void {
  if (done) return;
  done = true;
  registerChallanApprovals();
  registerAttendanceBridge();
}
