import { and, eq, inArray } from '@solarhr/db/orm';
import { jobOpenings } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';

/*
 * What a requisition does to its opening. Kept apart from the opening service so the requisition
 * service can call it without a circular import. Both run in the caller's transaction with the
 * caller's audit identity; the requisition's own permission check has already happened.
 */

/** The opening ends with its requisition: closed when it is filled, cancelled or closed. */
export async function closeOpeningForRequisition(
  s: ScopedSession,
  requisitionId: string,
  reason: string,
): Promise<void> {
  const [opening] = await s.tx
    .select()
    .from(jobOpenings)
    .where(
      and(
        eq(jobOpenings.orgId, s.actor.orgId),
        eq(jobOpenings.requisitionId, requisitionId),
        inArray(jobOpenings.status, ['draft', 'published', 'unpublished']),
      ),
    )
    .for('update');
  if (!opening) return;
  await s.tx
    .update(jobOpenings)
    .set({ status: 'closed', closedAt: new Date(), closeReason: reason, updatedBy: s.actor.userId })
    .where(eq(jobOpenings.id, opening.id));
  await s.audit({
    action: 'recruitment.opening.close',
    entityType: 'recruitment.opening',
    entityId: opening.id,
    before: { status: opening.status },
    after: { status: 'closed' },
    metadata: { reason, requisitionId },
  });
}

/** A requisition on hold takes its opening off the career page. It is not published again by itself. */
export async function unpublishOpeningForRequisition(
  s: ScopedSession,
  requisitionId: string,
): Promise<void> {
  const [opening] = await s.tx
    .select()
    .from(jobOpenings)
    .where(
      and(
        eq(jobOpenings.orgId, s.actor.orgId),
        eq(jobOpenings.requisitionId, requisitionId),
        eq(jobOpenings.status, 'published'),
      ),
    )
    .for('update');
  if (!opening) return;
  await s.tx
    .update(jobOpenings)
    .set({ status: 'unpublished', updatedBy: s.actor.userId })
    .where(eq(jobOpenings.id, opening.id));
  await s.audit({
    action: 'recruitment.opening.unpublish',
    entityType: 'recruitment.opening',
    entityId: opening.id,
    before: { status: 'published' },
    after: { status: 'unpublished' },
    metadata: { reason: 'requisition_on_hold', requisitionId },
  });
}
