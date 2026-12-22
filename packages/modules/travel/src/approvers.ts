import { and, eq, inArray } from '@solarhr/db/orm';
import { approvalActions, approvalRequests, expenseClaims } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { ACTUALS_ENTITY, TRIP_ENTITY } from './constants';
import type { TripRow } from './trail';

/**
 * Everyone who approved anything of a trip: every step of the trip's own approval, of the approval of
 * changed actuals and of the approval of its actuals claim, the person who acted and the person they acted for (a delegation). None of
 * them records money moving on that trip.
 */
export async function tripApprovers(
  s: ScopedSession,
  trip: Pick<TripRow, 'id' | 'approverId'>,
): Promise<Set<string>> {
  const claims = await s.tx
    .select({ id: expenseClaims.id, approverId: expenseClaims.approverId })
    .from(expenseClaims)
    .where(and(eq(expenseClaims.orgId, s.actor.orgId), eq(expenseClaims.tripId, trip.id)));
  const requests = await s.tx
    .select({ id: approvalRequests.id, entityType: approvalRequests.entityType })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        inArray(approvalRequests.entityId, [trip.id, ...claims.map((c) => c.id)]),
      ),
    );
  const ids = requests
    .filter(
      (r) =>
        r.entityType === TRIP_ENTITY ||
        r.entityType === ACTUALS_ENTITY ||
        r.entityType.startsWith('expenses.'),
    )
    .map((r) => r.id);
  const acted = ids.length
    ? await s.tx
        .select({ actor: approvalActions.actorId, behalf: approvalActions.onBehalfOfId })
        .from(approvalActions)
        .where(and(inArray(approvalActions.requestId, ids), eq(approvalActions.action, 'approve')))
    : [];
  return new Set(
    [
      trip.approverId,
      ...claims.map((c) => c.approverId),
      ...acted.flatMap((a) => [a.actor, a.behalf]),
    ].filter((id): id is string => Boolean(id)),
  );
}

/** Why `actor` may not record money moving on a trip: never the traveller, never anyone who approved it. */
export function refusePayer(
  actor: string,
  trip: Pick<TripRow, 'claimantUserId'>,
  approvers: ReadonlySet<string>,
): 'errors.travel.own.pay' | 'errors.travel.approverPays' | null {
  if (trip.claimantUserId && actor === trip.claimantUserId) return 'errors.travel.own.pay';
  if (approvers.has(actor)) return 'errors.travel.approverPays';
  return null;
}
