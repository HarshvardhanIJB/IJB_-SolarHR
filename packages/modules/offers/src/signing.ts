import { and, eq, isNotNull } from '@solarhr/db/orm';
import { offerVersions, signingRequests } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { cancelSigningRequest } from '@solarhr/core/esign';
import { trustedSession } from './context';

/**
 * Closes the signing request of any version of the offer that is still open (the candidate asked for
 * a revision, the offer expired or was withdrawn). Uses the system session: the staff who act hold
 * no e-signature permission of their own, and the audit entry of the offer names the person.
 */
export async function cancelSigning(
  s: ScopedSession,
  offerId: string,
  reason = 'The offer is no longer open.',
): Promise<void> {
  const rows = await s.tx
    .select({ id: signingRequests.id, status: signingRequests.status })
    .from(offerVersions)
    .innerJoin(signingRequests, eq(signingRequests.id, offerVersions.signingRequestId))
    .where(
      and(
        eq(offerVersions.orgId, s.actor.orgId),
        eq(offerVersions.offerId, offerId),
        isNotNull(offerVersions.signingRequestId),
      ),
    );
  const system = trustedSession(s);
  for (const row of rows) {
    if (row.status !== 'pending') continue;
    await cancelSigningRequest(system, { requestId: row.id, reason });
  }
}
