import { and, eq } from '@solarhr/db/orm';
import {
  people,
  pettyCashChanges,
  pettyCashDayCloses,
  pettyCashDrafts,
  pettyCashFloats,
  pettyCashReplenishmentLines,
  pettyCashReplenishments,
  pettyCashVouchers,
} from '@solarhr/db';
import { ConflictError, defineApprovalEntity, notify, type ScopedSession } from '@solarhr/core';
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
import { pettyCashEvents } from './events';
import { assertWithinLimit } from './limits';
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

/**
 * The custodian is told what they should no longer expect: cash that did arrive then shows as a
 * count difference they can explain.
 */
async function tellCustodian(s: ScopedSession, floatId: string, what: string): Promise<void> {
  const [row] = await s.tx
    .select({ code: pettyCashFloats.code, userId: people.userId })
    .from(pettyCashFloats)
    .innerJoin(people, eq(people.id, pettyCashFloats.custodianPersonId))
    .where(eq(pettyCashFloats.id, floatId));
  if (!row?.userId) return;
  await notify(s, {
    event: pettyCashEvents.calledOff,
    recipients: [row.userId],
    vars: { float: row.code, what },
    link: { path: `/staff/petty-cash/${floatId}` },
  });
}

/** Frees approved cash that never arrived: the target is called off and holds nothing. */
async function applyCallOff(s: ScopedSession, change: Awaited<ReturnType<typeof lockChange>>) {
  if (change.targetReplenishmentId) {
    const [row] = await s.tx
      .select()
      .from(pettyCashReplenishments)
      .where(eq(pettyCashReplenishments.id, change.targetReplenishmentId))
      .for('update');
    if (row!.status !== 'approved') throw new ConflictError('errors.pettycash.notCallable');
    await s.tx
      .update(pettyCashReplenishments)
      .set({ status: 'called_off' })
      .where(eq(pettyCashReplenishments.id, row!.id));
    await s.tx
      .update(pettyCashReplenishmentLines)
      .set({ live: false })
      .where(
        and(
          eq(pettyCashReplenishmentLines.replenishmentId, row!.id),
          eq(pettyCashReplenishmentLines.live, true),
        ),
      );
    await tellCustodian(s, change.floatId!, 'replenishment');
    return;
  }
  const [target] = await s.tx
    .select()
    .from(pettyCashChanges)
    .where(eq(pettyCashChanges.id, change.targetChangeId!))
    .for('update');
  if (target!.status !== 'approved' || target!.receivedAt) {
    throw new ConflictError('errors.pettycash.notCallable');
  }
  await s.tx
    .update(pettyCashChanges)
    .set({ status: 'called_off' })
    .where(eq(pettyCashChanges.id, target!.id));
  await tellCustodian(s, change.floatId!, target!.kind === 'open' ? 'opening cash' : 'top-up');
}

async function approveFloatChange({ session, request }: Decision): Promise<void> {
  const change = await lockChange(session, request.entityId);
  // Another change may have been approved since this one was asked: check the limit again.
  if (change.floatId && (change.kind === 'limit' || change.kind === 'topup')) {
    const float = await lockFloat(session, change.floatId);
    await assertWithinLimit(
      session,
      float,
      change.kind === 'limit'
        ? { limitPaise: change.proposedLimitPaise!, code: 'errors.pettycash.limitBelowHeld' }
        : {},
    );
  }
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
  if (change.kind === 'call_off') await applyCallOff(session, change);
  if (change.kind === 'handover') {
    // The outgoing custodian's unposted drafts are not the new custodian's to post.
    const discarded = await session.tx
      .update(pettyCashDrafts)
      .set({ status: 'discarded' })
      .where(and(eq(pettyCashDrafts.floatId, change.floatId!), eq(pettyCashDrafts.status, 'draft')))
      .returning({ id: pettyCashDrafts.id, amount: pettyCashDrafts.amountPaise });
    for (const draft of discarded) {
      await session.audit({
        action: 'pettycash.draft.discard',
        entityType: AUDIT.draft,
        entityId: draft.id,
        after: { amountPaise: draft.amount.toString(), atHandover: change.id },
      });
    }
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
    if (status === 'approved') {
      await assertWithinLimit(session, await lockFloat(session, row.floatId));
    }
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

/*
 * Everything on a float is about both its custodian when it was made and its custodian now: after a
 * handover neither approves it, and the engine routes it to somebody else.
 */
const ids = (values: (string | null | undefined)[]) => values.filter((v): v is string => !!v);

/** Changes (float changes and cancellations): then, proposed and now. */
async function changeSubjects(s: ScopedSession, request: { entityId: string }): Promise<string[]> {
  const [row] = await s.tx
    .select({
      custodian: pettyCashChanges.custodianPersonId,
      proposed: pettyCashChanges.proposedCustodianPersonId,
      holder: pettyCashFloats.custodianPersonId,
    })
    .from(pettyCashChanges)
    .innerJoin(pettyCashFloats, eq(pettyCashFloats.id, pettyCashChanges.floatId))
    .where(eq(pettyCashChanges.id, request.entityId));
  return ids([row?.custodian, row?.proposed, row?.holder]);
}

/** Records that carry their custodian: then and now. */
function recordSubjects(
  table: typeof pettyCashDrafts | typeof pettyCashDayCloses | typeof pettyCashReplenishments,
) {
  return async (s: ScopedSession, request: { entityId: string }): Promise<string[]> => {
    const [row] = await s.tx
      .select({ custodian: table.custodianPersonId, holder: pettyCashFloats.custodianPersonId })
      .from(table)
      .innerJoin(pettyCashFloats, eq(pettyCashFloats.id, table.floatId))
      .where(eq(table.id, request.entityId));
    return ids([row?.custodian, row?.holder]);
  };
}

export function registerPettyCashApprovals(): void {
  const readPermission = p['pettycash.float.read'];
  defineApprovalEntity({
    entityType: FLOAT_CHANGE_ENTITY,
    subject: 'person',
    readPermission,
    currentSubjects: changeSubjects,
    onApproved: approveFloatChange,
    onRejected: endChange('rejected'),
    onSentBack: noSendBack,
    onWithdrawn: endChange('withdrawn'),
  });
  defineApprovalEntity({
    entityType: CANCEL_ENTITY,
    subject: 'person',
    readPermission,
    currentSubjects: changeSubjects,
    onApproved: approveCancel,
    onRejected: endChange('rejected'),
    onSentBack: noSendBack,
    onWithdrawn: endChange('withdrawn'),
  });
  defineApprovalEntity({
    entityType: SETTINGS_ENTITY,
    // The limits bind every float, so every custodian is a subject: none of them approves.
    subject: 'optional',
    currentSubjects: async (s) =>
      (
        await s.tx
          .select({ custodian: pettyCashFloats.custodianPersonId })
          .from(pettyCashFloats)
          .where(
            and(eq(pettyCashFloats.orgId, s.actor.orgId), eq(pettyCashFloats.status, 'active')),
          )
      ).map((r) => r.custodian),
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
    currentSubjects: recordSubjects(pettyCashDrafts),
    onApproved: draftDecision('approved'),
    onRejected: draftDecision('rejected'),
    onSentBack: noSendBack,
    onWithdrawn: draftDecision('draft'),
  });
  defineApprovalEntity({
    entityType: VARIANCE_ENTITY,
    subject: 'person',
    readPermission,
    currentSubjects: recordSubjects(pettyCashDayCloses),
    onApproved: review('accepted'),
    onRejected: review('not_accepted'),
    onSentBack: reviewStays,
    onWithdrawn: reviewStays,
  });
  defineApprovalEntity({
    entityType: REPLENISHMENT_ENTITY,
    subject: 'person',
    readPermission,
    currentSubjects: recordSubjects(pettyCashReplenishments),
    onApproved: replenishmentDecision('approved'),
    onRejected: replenishmentDecision('rejected'),
    onSentBack: noSendBack,
    onWithdrawn: replenishmentDecision('withdrawn'),
  });
}
