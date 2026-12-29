import { registerAutomationApprovals } from './approvals';
// The built-in triggers and settable fields register themselves when imported.
import './triggers';
import './fields';

/** Everything automation plugs into core (idempotent). */
export function registerAutomationModule(): void {
  registerAutomationApprovals();
}
