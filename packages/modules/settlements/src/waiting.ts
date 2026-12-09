import { and, desc, eq } from '@solarhr/db/orm';
import {
  approvalActions,
  approvalAssignments,
  approvalRequestSteps,
  approvalRequests,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';

/*
 * The approval engine's "no one else can approve this" state for a settlement's open stage. The
 * leaver is the request's subject, so the engine never assigns them; when they were the only one
 * who could verify or approve, the stage waits with nobody and the engine records why. The
 * settlement page shows that state instead of waiting silently. Read with the same rule as the
 * engine's request detail (`getRequestDetail` in packages/core): the active step has no pending
 * assignment and its latest `step_unassigned` entry gives the engine's reason.
 */

/** The reason the engine writes on `step_unassigned` (packages/core `NO_OTHER_APPROVER`). */
const NO_OTHER_APPROVER = 'noOtherApprover';

export async function noOtherApprover(
  t: ScopedSession,
  entityType: string,
  settlementId: string,
): Promise<boolean> {
  const [request] = await t.tx
    .select({ id: approvalRequests.id, round: approvalRequests.round })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, t.actor.orgId),
        eq(approvalRequests.entityType, entityType),
        eq(approvalRequests.entityId, settlementId),
        eq(approvalRequests.status, 'pending'),
      ),
    );
  if (!request) return false;
  const [active] = await t.tx
    .select({ id: approvalRequestSteps.id, stepOrder: approvalRequestSteps.stepOrder })
    .from(approvalRequestSteps)
    .where(
      and(
        eq(approvalRequestSteps.requestId, request.id),
        eq(approvalRequestSteps.round, request.round),
        eq(approvalRequestSteps.status, 'active'),
      ),
    );
  if (!active) return false;
  const [pending] = await t.tx
    .select({ id: approvalAssignments.id })
    .from(approvalAssignments)
    .where(
      and(
        eq(approvalAssignments.requestStepId, active.id),
        eq(approvalAssignments.status, 'pending'),
      ),
    )
    .limit(1);
  if (pending) return false;
  const [unassigned] = await t.tx
    .select({ metadata: approvalActions.metadata })
    .from(approvalActions)
    .where(
      and(
        eq(approvalActions.requestId, request.id),
        eq(approvalActions.round, request.round),
        eq(approvalActions.stepOrder, active.stepOrder),
        eq(approvalActions.action, 'step_unassigned'),
      ),
    )
    .orderBy(desc(approvalActions.seq))
    .limit(1);
  return (
    (unassigned?.metadata as { reason?: string } | null | undefined)?.reason === NO_OTHER_APPROVER
  );
}
