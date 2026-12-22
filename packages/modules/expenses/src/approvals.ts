import { and, asc, eq } from '@solarhr/db/orm';
import { expenseBills, expenseClaims } from '@solarhr/db';
import { ConflictError, defineApprovalEntity, type ScopedSession } from '@solarhr/core';

/** What the engine hands a decision handler (the part this module reads). */
type ApprovalHandlerInput = Parameters<
  NonNullable<Parameters<typeof defineApprovalEntity>[0]['onApproved']>
>[0];
import { AUDIT, CLAIM_ENTITY, EMERGENCY_ENTITY } from './constants';
import { now as clockNow } from './clock';
import type { ClaimStage } from './events';
import { tellClaimant } from './notify';
import { expensePermissions as p } from './permissions';
import { splitTaxable } from './pure';
import { recordEvent, type ClaimRow } from './trail';

/*
 * The approval of a claim goes through the approval engine; the workflow (reporting manager, then
 * finance and a director above their thresholds, HR for an exception) is data. The emergency fast
 * track is a second workflow of its own. The engine refuses the claimant and the verifier as
 * approvers; the database refuses them again when the claim moves to approved.
 */

async function lock(s: ScopedSession, id: string): Promise<ClaimRow> {
  const [row] = await s.tx
    .select()
    .from(expenseClaims)
    .where(and(eq(expenseClaims.orgId, s.actor.orgId), eq(expenseClaims.id, id)))
    .for('update');
  if (!row) throw new ConflictError('errors.expenses.notFound');
  return row;
}

async function change(
  s: ScopedSession,
  claim: ClaimRow,
  status: 'approved' | 'rejected' | 'sent_back' | 'withdrawn',
  comment: string | null,
  stage: ClaimStage,
): Promise<void> {
  await s.tx
    .update(expenseClaims)
    .set({ status, updatedBy: s.actor.userId })
    .where(eq(expenseClaims.id, claim.id));
  await s.audit({
    action: `expenses.claim.${status}`,
    entityType: AUDIT.claim,
    entityId: claim.id,
  });
  await recordEvent(s, claim, { action: status, toStatus: status, note: comment });
  await tellClaimant(s, claim, stage);
}

/** The decision handlers of one entity type: the regular cycle (verified first) or the fast track (straight to the approver). */
function handlers(emergency: boolean) {
  return {
    readPermission: p['expenses.claim.read'],
    onApproved: async ({ session, request }: ApprovalHandlerInput) => {
      const claim = await lock(session, request.entityId);
      if (claim.status !== (emergency ? 'submitted' : 'verified')) {
        throw new ConflictError('errors.expenses.notApprovable');
      }
      const bills = await session.tx
        .select()
        .from(expenseBills)
        .where(eq(expenseBills.claimId, claim.id))
        .orderBy(asc(expenseBills.lineNo));
      // A regular claim is approved at what the verifier accepted; an emergency one at what was claimed.
      const amount = emergency ? claim.claimedPaise : (claim.verifiedPaise ?? 0n);
      const split = emergency
        ? splitTaxable(bills.map((b) => ({ amount: b.amountPaise, taxable: b.taxable ?? false })))
        : { taxable: claim.taxablePaise ?? 0n, nonTaxable: claim.nonTaxablePaise ?? 0n };
      await session.tx
        .update(expenseClaims)
        .set({
          status: 'approved',
          approvedPaise: amount,
          taxablePaise: split.taxable,
          nonTaxablePaise: split.nonTaxable,
          approverId: session.actor.userId,
          approvedAt: clockNow(),
          updatedBy: session.actor.userId,
        })
        .where(eq(expenseClaims.id, claim.id));
      await session.audit({
        action: 'expenses.claim.approve',
        entityType: AUDIT.claim,
        entityId: claim.id,
        after: { approved: amount.toString() },
      });
      await recordEvent(session, claim, {
        action: 'approved',
        toStatus: 'approved',
        detail: { approved: amount.toString(), fastTrack: emergency },
      });
      await tellClaimant(session, claim, 'approved');
    },
    onRejected: async ({ session, request, comment }: ApprovalHandlerInput) => {
      await change(
        session,
        await lock(session, request.entityId),
        'rejected',
        comment ?? null,
        'rejected',
      );
    },
    onSentBack: async ({ session, request, comment }: ApprovalHandlerInput) => {
      await change(
        session,
        await lock(session, request.entityId),
        'sent_back',
        comment ?? null,
        'sent_back',
      );
    },
    onWithdrawn: async ({ session, request }: ApprovalHandlerInput) => {
      const claim = await lock(session, request.entityId);
      // A claim that settles a trip stays with its approvers: the throw leaves the request open.
      if (claim.tripId) throw new ConflictError('errors.expenses.tripClaimStep');
      await change(session, claim, 'withdrawn', null, 'withdrawn');
    },
  };
}

export function registerClaimApprovals(): void {
  defineApprovalEntity({ entityType: CLAIM_ENTITY, subject: 'person', ...handlers(false) });
  defineApprovalEntity({ entityType: EMERGENCY_ENTITY, subject: 'person', ...handlers(true) });
}
