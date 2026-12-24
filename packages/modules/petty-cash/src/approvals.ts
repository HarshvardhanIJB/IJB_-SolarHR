import { and, eq } from '@solarhr/db/orm';
import {
  pettyCashChanges,
  pettyCashDayCloses,
  pettyCashDrafts,
  pettyCashFloats,
  pettyCashReplenishmentLines,
  pettyCashReplenishments,
  pettyCashVouchers,
} from '@solarhr/db';
import { ConflictError, defineApprovalEntity, type ScopedSession } from '@solarhr/core';
import { lockFloat } from './access';
import {
  AUDIT,
  CANCEL_ENTITY,
  FLOAT_CHANGE_ENTITY,
  REPLENISHMENT_ENTITY,
  SETTINGS_ENTITY,
  VARIANCE_ENTITY,
  VOUCHER_ENTITY,
} from './constants';
import { pettyCashPermissions as p } from './permissions';
import { insertVoucher } from './posting';
import { applySettings } from './settings';
import { onOpenReplenishment } from './vouchers';

/*
 * What happens when a request is decided. The workflows are data; the engine refuses the maker,
 * the submitter and the custodian the request is about; the database refuses them again.
 */

/** What the engine hands a decision handler (the part this module reads). */
type Decision = Parameters<
  NonNullable<Parameters<typeof defineApprovalEntity>[0]['onApproved']>
>[0];

const decided = (s: ScopedSession) => ({ decidedBy: s.actor.userId, decidedAt: new Date() });

async function lockChange(s: ScopedSession, id: string) {
  const [found] = await s.tx
    .select()
    .from(pettyCashChanges)
    .where(and(eq(pettyCashChanges.orgId, s.actor.orgId), eq(pettyCashChanges.id, id)));
  if (!found) throw new ConflictError('errors.pettycash.notFound');
  if (found.floatId) await lockFloat(s, found.floatId);
  const [row] = await s.tx
    .select()
    .from(pettyCashChanges)
    .where(eq(pettyCashChanges.id, id))
    .for('update');
  if (row!.status !== 'pending') throw new ConflictError('errors.pettycash.notPending');
  return row!;
}

async function approveFloatChange({ session, request }: Decision): Promise<void> {
  const change = await lockChange(session, request.entityId);
  await session.tx
    .update(pettyCashChanges)
    .set({ status: 'approved', ...decided(session) })
    .where(eq(pettyCashChanges.id, change.id));
  const moved =
    change.kind === 'open'
      ? {
          status: 'active',
          custodianPersonId: change.proposedCustodianPersonId!,
          limitPaise: change.proposedLimitPaise!,
        }
      : change.kind === 'limit'
        ? { limitPaise: change.proposedLimitPaise! }
        : change.kind === 'handover'
          ? { custodianPersonId: change.proposedCustodianPersonId! }
          : null;
  if (moved) {
    await session.tx
      .update(pettyCashFloats)
      .set({ ...moved, appliedChangeId: change.id, updatedBy: session.actor.userId })
      .where(eq(pettyCashFloats.id, change.floatId!));
  }
  if (change.kind === 'handover') {
    // The outgoing custodian's unposted drafts are not the new custodian's to post.
    await session.tx
      .update(pettyCashDrafts)
      .set({ status: 'discarded' })
      .where(
        and(eq(pettyCashDrafts.floatId, change.floatId!), eq(pettyCashDrafts.status, 'draft')),
      );
  }
  await session.audit({
    action: `pettycash.${change.kind}.approve`,
    entityType: AUDIT.change,
    entityId: change.id,
    after: {
      floatId: change.floatId,
      ...(change.amountPaise !== null ? { amountPaise: change.amountPaise.toString() } : {}),
      ...(change.proposedLimitPaise !== null
        ? { limitPaise: change.proposedLimitPaise.toString() }
        : {}),
      ...(change.proposedCustodianPersonId
        ? { custodianPersonId: change.proposedCustodianPersonId }
        : {}),
      ...(change.variancePaise !== null ? { variancePaise: change.variancePaise.toString() } : {}),
    },
  });
}

/** Rejected, sent back or withdrawn: the change is over, and a float never opened stays closed. */
function endChange(status: 'rejected' | 'withdrawn') {
  return async ({ session, request }: Decision): Promise<void> => {
    const change = await lockChange(session, request.entityId);
    await session.tx
      .update(pettyCashChanges)
      .set({ status, ...(status === 'rejected' ? decided(session) : {}) })
      .where(eq(pettyCashChanges.id, change.id));
    if (change.kind === 'open') {
      await session.tx
        .update(pettyCashFloats)
        .set({ status: 'rejected', appliedChangeId: change.id })
        .where(eq(pettyCashFloats.id, change.floatId!));
    }
    await session.audit({
      action: `pettycash.${change.kind}.${status}`,
      entityType: AUDIT.change,
      entityId: change.id,
    });
  };
}

async function approveCancel({ session, request }: Decision): Promise<void> {
  const change = await lockChange(session, request.entityId);
  const float = await lockFloat(session, change.floatId!);
  const [voucher] = await session.tx
    .select()
    .from(pettyCashVouchers)
    .where(eq(pettyCashVouchers.id, change.voucherId!));
  if (await onOpenReplenishment(session, voucher!.id)) {
    throw new ConflictError('errors.pettycash.onReplenishment');
  }
  await session.tx
    .update(pettyCashChanges)
    .set({ status: 'approved', ...decided(session) })
    .where(eq(pettyCashChanges.id, change.id));
  await insertVoucher(session, float, {
    type: voucher!.type === 'payment' ? 'receipt' : 'payment',
    source: 'reversal',
    party: voucher!.party,
    purpose: voucher!.purpose,
    categoryCode: voucher!.categoryCode,
    amountPaise: voucher!.amountPaise,
    changeId: change.id,
    reversesVoucherId: voucher!.id,
    reason: change.reason,
    approvedBy: session.actor.userId,
  });
}

async function lockDraft(s: ScopedSession, id: string) {
  const [found] = await s.tx
    .select({ floatId: pettyCashDrafts.floatId })
    .from(pettyCashDrafts)
    .where(and(eq(pettyCashDrafts.orgId, s.actor.orgId), eq(pettyCashDrafts.id, id)));
  if (!found) throw new ConflictError('errors.pettycash.notFound');
  await lockFloat(s, found.floatId);
  const [row] = await s.tx
    .select()
    .from(pettyCashDrafts)
    .where(eq(pettyCashDrafts.id, id))
    .for('update');
  if (row!.status !== 'awaiting_approval') throw new ConflictError('errors.pettycash.notPending');
  return row!;
}

function draftDecision(status: 'approved' | 'rejected' | 'draft') {
  return async ({ session, request }: Decision): Promise<void> => {
    const draft = await lockDraft(session, request.entityId);
    await session.tx
      .update(pettyCashDrafts)
      .set({ status, ...(status === 'draft' ? {} : decided(session)) })
      .where(eq(pettyCashDrafts.id, draft.id));
    await session.audit({
      action: `pettycash.draft.${status === 'draft' ? 'return' : status}`,
      entityType: AUDIT.draft,
      entityId: draft.id,
      after: { amountPaise: draft.amountPaise.toString() },
    });
  };
}

function review(status: 'accepted' | 'not_accepted') {
  return async ({ session, request }: Decision): Promise<void> => {
    const [row] = await session.tx
      .update(pettyCashDayCloses)
      .set({ reviewStatus: status, reviewedBy: session.actor.userId, reviewedAt: new Date() })
      .where(
        and(
          eq(pettyCashDayCloses.orgId, session.actor.orgId),
          eq(pettyCashDayCloses.id, request.entityId),
          eq(pettyCashDayCloses.reviewStatus, 'pending'),
        ),
      )
      .returning();
    if (!row) throw new ConflictError('errors.pettycash.notPending');
    await session.audit({
      action: `pettycash.day.variance_${status}`,
      entityType: AUDIT.day,
      entityId: row.id,
      after: { day: row.day, variancePaise: row.variancePaise.toString() },
    });
  };
}

/**
 * A sent-back request stays open in the engine and could never be asked again, so nothing of petty
 * cash is sent back: it is approved, rejected, or taken back by its maker.
 */
const noSendBack = async (): Promise<void> => {
  throw new ConflictError('errors.pettycash.noSendBack');
};

/** A difference stays on record: its review cannot be taken back or sent back. */
const reviewStays = async (): Promise<void> => {
  throw new ConflictError('errors.pettycash.reviewStays');
};

async function lockReplenishment(s: ScopedSession, id: string) {
  const [found] = await s.tx
    .select({ floatId: pettyCashReplenishments.floatId })
    .from(pettyCashReplenishments)
    .where(
      and(eq(pettyCashReplenishments.orgId, s.actor.orgId), eq(pettyCashReplenishments.id, id)),
    );
  if (!found) throw new ConflictError('errors.pettycash.notFound');
  await lockFloat(s, found.floatId);
  const [row] = await s.tx
    .select()
    .from(pettyCashReplenishments)
    .where(eq(pettyCashReplenishments.id, id))
    .for('update');
  if (row!.status !== 'requested') throw new ConflictError('errors.pettycash.notPending');
  return row!;
}

function replenishmentDecision(status: 'approved' | 'rejected' | 'withdrawn') {
  return async ({ session, request }: Decision): Promise<void> => {
    const row = await lockReplenishment(session, request.entityId);
    await session.tx
      .update(pettyCashReplenishments)
      .set({ status, ...(status === 'withdrawn' ? {} : decided(session)) })
      .where(eq(pettyCashReplenishments.id, row.id));
    if (status !== 'approved') {
      await session.tx
        .update(pettyCashReplenishmentLines)
        .set({ live: false })
        .where(
          and(
            eq(pettyCashReplenishmentLines.replenishmentId, row.id),
            eq(pettyCashReplenishmentLines.live, true),
          ),
        );
    }
    await session.audit({
      action: `pettycash.replenishment.${status}`,
      entityType: AUDIT.replenishment,
      entityId: row.id,
      after: { amountPaise: row.amountPaise.toString() },
    });
  };
}

export function registerPettyCashApprovals(): void {
  const readPermission = p['pettycash.float.read'];
  defineApprovalEntity({
    entityType: FLOAT_CHANGE_ENTITY,
    subject: 'person',
    readPermission,
    // Both custodians of a handover, and whoever holds the float now.
    currentSubjects: async (s, request) => {
      const [change] = await s.tx
        .select({
          custodian: pettyCashChanges.custodianPersonId,
          proposed: pettyCashChanges.proposedCustodianPersonId,
          holder: pettyCashFloats.custodianPersonId,
        })
        .from(pettyCashChanges)
        .innerJoin(pettyCashFloats, eq(pettyCashFloats.id, pettyCashChanges.floatId))
        .where(eq(pettyCashChanges.id, request.entityId));
      return change
        ? [change.custodian, change.proposed, change.holder].filter((v): v is string => !!v)
        : [];
    },
    onApproved: approveFloatChange,
    onRejected: endChange('rejected'),
    onSentBack: noSendBack,
    onWithdrawn: endChange('withdrawn'),
  });
  defineApprovalEntity({
    entityType: CANCEL_ENTITY,
    subject: 'person',
    readPermission,
    onApproved: approveCancel,
    onRejected: endChange('rejected'),
    onSentBack: noSendBack,
    onWithdrawn: endChange('withdrawn'),
  });
  defineApprovalEntity({
    entityType: SETTINGS_ENTITY,
    subject: 'none',
    noSubjectReason: 'The limits apply to every float; no one person is the subject.',
    readPermission: p['pettycash.settings.read'],
    onApproved: async ({ session, request }: Decision) => {
      const change = await lockChange(session, request.entityId);
      await session.tx
        .update(pettyCashChanges)
        .set({ status: 'approved', ...decided(session) })
        .where(eq(pettyCashChanges.id, change.id));
      await applySettings(session, change.id);
      await session.audit({
        action: 'pettycash.settings.approve',
        entityType: AUDIT.change,
        entityId: change.id,
      });
    },
    onRejected: endChange('rejected'),
    onSentBack: noSendBack,
    onWithdrawn: endChange('withdrawn'),
  });
  defineApprovalEntity({
    entityType: VOUCHER_ENTITY,
    subject: 'person',
    readPermission,
    onApproved: draftDecision('approved'),
    onRejected: draftDecision('rejected'),
    onSentBack: noSendBack,
    onWithdrawn: draftDecision('draft'),
  });
  defineApprovalEntity({
    entityType: VARIANCE_ENTITY,
    subject: 'person',
    readPermission,
    onApproved: review('accepted'),
    onRejected: review('not_accepted'),
    onSentBack: reviewStays,
    onWithdrawn: reviewStays,
  });
  defineApprovalEntity({
    entityType: REPLENISHMENT_ENTITY,
    subject: 'person',
    readPermission,
    onApproved: replenishmentDecision('approved'),
    onRejected: replenishmentDecision('rejected'),
    onSentBack: noSendBack,
    onWithdrawn: replenishmentDecision('withdrawn'),
  });
}
