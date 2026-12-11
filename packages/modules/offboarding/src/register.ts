import '@solarhr/module-org';
import '@solarhr/module-settlements';
import { registerChangeApproval } from './changes';
import { registerExitApprovals } from './cases';

let done = false;
/** What the module plugs in: its three approval entities. */
export function registerOffboardingModule(): void {
  if (done) return;
  done = true;
  registerExitApprovals();
  registerChangeApproval();
}
