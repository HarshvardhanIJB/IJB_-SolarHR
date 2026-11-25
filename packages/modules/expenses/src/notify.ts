import { notify, type ScopedSession } from '@solarhr/core';
import { expenseEvents } from './events';
import type { ClaimRow } from './trail';

/** Tells the claimant a claim moved. The words carry the reference and the stage, never an amount. */
export async function tellClaimant(
  s: ScopedSession,
  claim: Pick<ClaimRow, 'id' | 'serial' | 'claimantUserId'>,
  stage: string,
): Promise<void> {
  if (!claim.claimantUserId || !claim.serial) return;
  await notify(s, {
    event: expenseEvents.moved,
    recipients: [claim.claimantUserId],
    vars: { serial: claim.serial, stage },
    link: { path: `/staff/me/claims/${claim.id}` },
  });
}
