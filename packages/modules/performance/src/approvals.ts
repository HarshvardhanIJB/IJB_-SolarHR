import { and, eq } from '@solarhr/db/orm';
import { performanceGoalChanges } from '@solarhr/db';
import { ConflictError, defineApprovalEntity, type ScopedSession } from '@solarhr/core';
import { AUDIT, GOAL_CHANGE_ENTITY } from './constants';
import { now as clockNow } from './clock';
import { applyStoredPatch } from './goals';
import { performancePermissions as p } from './permissions';

/** What the engine hands a decision handler (the part this module reads). */
type ApprovalHandlerInput = Parameters<
  NonNullable<Parameters<typeof defineApprovalEntity>[0]['onApproved']>
>[0];

/*
 * A change to a goal after its cycle's lock date goes through the approval engine: the workflow
 * (the person's reporting manager, HR as the fallback; data) decides it, the engine refuses the one
 * who asked, and the decision applies or discards the stored change. The change row is the trail.
 */

async function lock(s: ScopedSession, id: string) {
  const [row] = await s.tx
    .select()
    .from(performanceGoalChanges)
    .where(and(eq(performanceGoalChanges.orgId, s.actor.orgId), eq(performanceGoalChanges.id, id)))
    .for('update');
  if (!row) throw new ConflictError('errors.performance.goalNotFound');
  return row;
}

async function close(
  s: ScopedSession,
  id: string,
  status: 'approved' | 'rejected' | 'sent_back' | 'withdrawn',
  comment: string | null,
): Promise<void> {
  const change = await lock(s, id);
  if (change.status !== 'pending' && change.status !== 'sent_back')
    throw new ConflictError('errors.performance.changeDecided');
  if (status === 'approved') await applyStoredPatch(s, change.goalId, change.patch);
  await s.tx
    .update(performanceGoalChanges)
    .set({
      status,
      decidedBy: s.actor.userId,
      decidedAt: clockNow(),
      decisionComment: comment,
    })
    .where(eq(performanceGoalChanges.id, change.id));
  await s.audit({
    action: `performance.goal_change.${status}`,
    entityType: AUDIT.goalChange,
    entityId: change.id,
    before: change.before,
    after: status === 'approved' ? change.patch : null,
    metadata: { goalId: change.goalId },
  });
}

export function registerGoalChangeApproval(): void {
  defineApprovalEntity({
    entityType: GOAL_CHANGE_ENTITY,
    subject: 'optional',
    readPermission: p['performance.goal.read'],
    onApproved: async ({ session, request, comment }: ApprovalHandlerInput) =>
      close(session, request.entityId, 'approved', comment ?? null),
    onRejected: async ({ session, request, comment }: ApprovalHandlerInput) =>
      close(session, request.entityId, 'rejected', comment ?? null),
    onSentBack: async ({ session, request, comment }: ApprovalHandlerInput) =>
      close(session, request.entityId, 'sent_back', comment ?? null),
    onWithdrawn: async ({ session, request }: ApprovalHandlerInput) =>
      close(session, request.entityId, 'withdrawn', null),
  });
}
