import { getFieldCipher, ScopedSession } from '@solarhr/core';
import '@solarhr/module-people';
import { registerOfferAcceptedHook } from '@solarhr/module-offers';
import { openCase } from './cases';
import { registerCaseOwner } from './files';
import { registerKitRevealApproval } from './kit/reveals';

/*
 * What the module plugs in, once at import: the owner of a case's documents (so the scope and the
 * person a file belongs to come from the case record) and the hook that opens a case when a candidate
 * accepts an offer. The hook runs in the acceptance's transaction, so it must never fail it: opening
 * runs in a savepoint, a failure is logged by class only, and HR can start the case by hand.
 */

registerCaseOwner();
registerKitRevealApproval();

registerOfferAcceptedHook(async (s, event) => {
  try {
    await s.tx.transaction((inner) =>
      openCase(
        new ScopedSession(inner, s.actor, getFieldCipher()),
        event.applicationId,
        'offer_accepted',
      ),
    );
  } catch (error) {
    console.warn(`[onboarding] could not open a case after acceptance: ${(error as Error).name}`);
  }
});

export {};
