import '@solarhr/module-org';
import { registerSettlementGate } from '@solarhr/module-settlements';
import { registerChangeApproval } from './changes';
import { registerExitApprovals } from './cases';
import { clearanceBlocks } from './gate';
import { CLEARANCE_GATE } from './constants';

let done = false;
/** What the module plugs in: its approval entities and the clearance gate on settlements. */
export function registerOffboardingModule(): void {
  if (done) return;
  done = true;
  registerExitApprovals();
  registerChangeApproval();
  registerSettlementGate(CLEARANCE_GATE, clearanceBlocks);
}
