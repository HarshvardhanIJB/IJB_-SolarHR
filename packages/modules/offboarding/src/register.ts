import '@solarhr/module-org';
import { registerFormerPaymentCheck, registerSettlementGate } from '@solarhr/module-settlements';
import { registerReleaseAccess } from '@solarhr/module-payroll-outputs';
import { reopenForReleasedPay } from './access';
import { registerChangeApproval } from './changes';
import { registerExitApprovals } from './cases';
import { clearanceBlocks } from './gate';
import { CLEARANCE_GATE } from './constants';
import { exitCaseFindings, FORMER_PAYMENT_CHECK } from './former-check';

let done = false;
/**
 * What the module plugs in: its approval entities, the clearance gate on settlements, its check in
 * front of payments after exit (a death case: never paid through payroll after leaving), and the
 * sign-in payroll asks to open again for held pay released after a leaver's access ended.
 */
export function registerOffboardingModule(): void {
  if (done) return;
  done = true;
  registerExitApprovals();
  registerChangeApproval();
  registerSettlementGate(CLEARANCE_GATE, clearanceBlocks);
  registerReleaseAccess(reopenForReleasedPay);
  registerFormerPaymentCheck(FORMER_PAYMENT_CHECK, (s, people) =>
    exitCaseFindings(
      s,
      people.map((x) => x.personId),
    ),
  );
}
