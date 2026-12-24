import { and, eq } from '@solarhr/db/orm';
import { onboardingKitRenders } from '@solarhr/db';
import { ConflictError, getFieldCipher, ScopedSession, systemActor } from '@solarhr/core';
import { cancelSigningRequest } from '@solarhr/core/esign';

/*
 * A cancelled case asks nobody to sign any more. What was already given and signed stays with the
 * case: the product has no purge of a case's data, and the kit's rows go when the case row does.
 */

export async function cancelKitSigning(s: ScopedSession, caseId: string): Promise<void> {
  const open = await s.tx
    .select()
    .from(onboardingKitRenders)
    .where(
      and(
        eq(onboardingKitRenders.orgId, s.actor.orgId),
        eq(onboardingKitRenders.caseId, caseId),
        eq(onboardingKitRenders.signState, 'unsigned'),
        eq(onboardingKitRenders.superseded, false),
      ),
    );
  const trusted = new ScopedSession(
    s.tx,
    systemActor(s.actor.orgId, s.actor.request),
    getFieldCipher(),
  );
  for (const row of open) {
    await s.tx
      .update(onboardingKitRenders)
      .set({ superseded: true })
      .where(eq(onboardingKitRenders.id, row.id));
    if (!row.signingRequestId) continue;
    try {
      await cancelSigningRequest(trusted, {
        requestId: row.signingRequestId,
        reason: 'The onboarding case was cancelled.',
      });
    } catch (error) {
      // Already closed (signed, declined or expired): nothing to cancel.
      if (!(error instanceof ConflictError)) throw error;
    }
  }
}
