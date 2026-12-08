import { and, eq, or } from '@solarhr/db/orm';
import { approvalAssignments, approvalRequestSteps, people } from '@solarhr/db';
import { AccessDeniedError, type ApprovalOutcomeContext, type ScopedSession } from '@solarhr/core';

/*
 * Nobody decides about themselves. The approval engine keeps the maker and the submitter out, not
 * the person a request is about, so the modules whose requests are about a person (or about what a
 * person holds) do both halves here: take that person off the request's approvers, and refuse the
 * decision if it is theirs all the same (a later step, a delegation, a reassignment).
 */

async function userOf(s: ScopedSession, personId: string): Promise<string | null> {
  const [person] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  return person?.userId ?? null;
}

/** After submitting (or sending again): the request is not in the person's own approval list. */
export async function keepSubjectFromDeciding(
  trusted: ScopedSession,
  requestId: string,
  personId: string,
): Promise<void> {
  const userId = await userOf(trusted, personId);
  if (!userId) return;
  const removed = await trusted.tx
    .update(approvalAssignments)
    .set({ status: 'superseded' })
    .where(
      and(
        eq(approvalAssignments.orgId, trusted.actor.orgId),
        eq(approvalAssignments.requestId, requestId),
        eq(approvalAssignments.approverId, userId),
        eq(approvalAssignments.status, 'pending'),
      ),
    )
    .returning({ id: approvalAssignments.id });
  if (removed.length === 0) return;
  await trusted.audit({
    action: 'approvals.assignment.subject_removed',
    entityType: 'approvals.request',
    entityId: requestId,
    metadata: { approverId: userId },
  });
}

/** In an approval outcome: refuses when the person it is about decides, now or at an earlier step. */
export async function refuseOwnDecision(
  context: ApprovalOutcomeContext,
  personId: string,
  code: string,
): Promise<void> {
  const { session, trusted, request } = context;
  const userId = await userOf(trusted, personId);
  if (!userId) return;
  if (session.actor.userId === userId) throw new AccessDeniedError(code);
  const [theirs] = await trusted.tx
    .select({ id: approvalAssignments.id })
    .from(approvalAssignments)
    .innerJoin(approvalRequestSteps, eq(approvalRequestSteps.id, approvalAssignments.requestStepId))
    .where(
      and(
        eq(approvalAssignments.orgId, trusted.actor.orgId),
        eq(approvalAssignments.requestId, request.id),
        eq(approvalRequestSteps.round, request.round),
        eq(approvalAssignments.status, 'approved'),
        or(eq(approvalAssignments.approverId, userId), eq(approvalAssignments.actedBy, userId)),
      ),
    );
  if (theirs) throw new AccessDeniedError(code);
}
