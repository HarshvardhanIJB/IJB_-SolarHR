import { notify, type ScopedSession } from '@solarhr/core';
import { expenseEvents, type ClaimStage } from './events';
import type { ClaimRow } from './trail';

/** Tells the claimant a claim reached a stage. The words belong to the stage's notification event; only the reference travels. */
export async function tellClaimant(
  s: ScopedSession,
  claim: Pick<ClaimRow, 'id' | 'serial' | 'claimantUserId'>,
  stage: ClaimStage,
): Promise<void> {
  if (!claim.claimantUserId || !claim.serial) return;
  await notify(s, {
    event: expenseEvents[stage],
    recipients: [claim.claimantUserId],
    vars: { serial: claim.serial },
    link: { path: `/staff/me/claims/${claim.id}` },
  });
}
