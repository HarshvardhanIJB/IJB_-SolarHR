import { and, desc, eq, inArray, isNotNull, or, sql } from '@solarhr/db/orm';
import { approvalRequests, incentiveCycles, incentiveLines, salaryComponents } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  approveRequest,
  defineApprovalEntity,
  rejectRequest,
  resubmitRequest,
  submitForApproval,
  withdrawRequestAsSystem,
  type ScopedSession,
} from '@solarhr/core';
import { APPROVE_ENTITY, AUDIT, RESUBMIT_COMMENT, VERIFY_ENTITY } from './constants';
import { ownPerson, requirePermission, trustedSession } from './context';
import {
  assertPeriodUnchanged,
  cycleRow,
  isStale,
  paysPerson,
  writeEvent,
  type CycleRow,
} from './cycles';
import { incentivePermissions as p } from './permissions';
import { fromJson, refuseStage, type SchemeTerms } from './pure';
import { schemeRow } from './schemes';

/*
 * The stages of a cycle: compute, verify, approve, pay. Verifying and approving go through the
 * approval engine (a one-step workflow each, held as data); this file adds what the engine does not
 * know: whoever computed the cycle, whoever verified it and whoever approves it are three different
 * people, and nobody takes a stage of a cycle that pays them. Sending back reopens the cycle as a
 * draft with the reason. A cycle that has been computed, verified or approved again after the inputs
 * changed is stale and must be computed again.
 */

async function ownPersonIdOrNull(s: ScopedSession): Promise<string | null> {
  try {
    return (await ownPerson(s)).personId;
  } catch {
    return null;
  }
}

/** Whoever the cycle pays something cannot send, verify or approve it (a line of nothing does not count). */
async function refusePayee(s: ScopedSession, cycleId: string): Promise<void> {
  const me = await ownPersonIdOrNull(s);
  if (me === null) return;
  if (await paysPerson(trustedSession(s), cycleId, me))
    throw new AccessDeniedError('errors.incentives.stage.ownPayout');
}

function refuse(action: 'verify' | 'approve', actor: string | null, cycle: CycleRow): void {
  if (!actor) throw new AccessDeniedError();
  const key = refuseStage(action, actor, {
    preparedBy: cycle.preparedBy,
    verifiedBy: cycle.verifiedBy,
  });
  if (key) throw new AccessDeniedError(key);
}

async function openRequest(s: ScopedSession, entityType: string, cycleId: string) {
  const [request] = await s.tx
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, entityType),
        eq(approvalRequests.entityId, cycleId),
        inArray(approvalRequests.status, ['pending']),
      ),
    );
  if (!request) throw new NotFoundError();
  return request;
}

async function submitStage(
  s: ScopedSession,
  input: { entityType: string; cycleId: string; makerId: string; title: string },
): Promise<void> {
  const [sentBack] = await s.tx
    .select({
      id: approvalRequests.id,
      makerId: approvalRequests.makerId,
      submittedBy: approvalRequests.submittedBy,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, input.entityType),
        eq(approvalRequests.entityId, input.cycleId),
        eq(approvalRequests.status, 'sent_back'),
      ),
    );
  if (sentBack) {
    // The one who sent it can go on with it; anyone else (another computer, a different verifier)
    // replaces it with a request of their own, so nobody is stuck behind a person who is away.
    if (sentBack.makerId === s.actor.userId || sentBack.submittedBy === s.actor.userId) {
      await resubmitRequest(s, sentBack.id, { title: input.title, comment: null });
      return;
    }
    await withdrawRequestAsSystem(trustedSession(s), sentBack.id, {
      comment: RESUBMIT_COMMENT,
      causedBy: { entityType: 'incentives.cycle', entityId: input.cycleId },
    });
  }
  await submitForApproval(s, {
    entityType: input.entityType,
    entityId: input.cycleId,
    makerId: input.makerId,
    title: input.title,
    facts: {},
  });
}

async function move(
  s: ScopedSession,
  cycle: CycleRow,
  to: CycleRow['status'],
  patch: Partial<typeof incentiveCycles.$inferInsert>,
  action: string,
  comment?: string | null,
): Promise<void> {
  const [updated] = await trustedSession(s)
    .tx.update(incentiveCycles)
    .set({ status: to, ...patch })
    .where(and(eq(incentiveCycles.id, cycle.id), eq(incentiveCycles.status, cycle.status)))
    .returning({ id: incentiveCycles.id });
  if (!updated) throw new ConflictError('errors.incentives.cycleChanged');
  await writeEvent(s, cycle.id, action, { from: cycle.status, to, note: comment ?? null });
  await s.audit({
    action: `incentives.cycle.${action}`,
    entityType: AUDIT.cycle,
    entityId: cycle.id,
    before: { status: cycle.status },
    after: { status: to },
  });
}

async function titleFor(s: ScopedSession, cycle: CycleRow, verb: string): Promise<string> {
  const scheme = await schemeRow(s, cycle.schemeId);
  return `${verb}: ${scheme.name}, ${cycle.serial}`.slice(0, 200);
}

/** What is needed before money moves: something to pay, and the salary component to pay it under. */
async function assertPayable(s: ScopedSession, cycle: CycleRow): Promise<void> {
  const [row] = await trustedSession(s)
    .tx.select({
      total: sql<string>`coalesce(sum(${incentiveLines.amountPaise}), 0)::text`,
    })
    .from(incentiveLines)
    .where(and(eq(incentiveLines.orgId, s.actor.orgId), eq(incentiveLines.cycleId, cycle.id)));
  if (BigInt(row?.total ?? '0') === 0n) throw new ConflictError('errors.incentives.nothingToPay');
  const terms = fromJson<SchemeTerms>(cycle.terms);
  const [component] = await trustedSession(s)
    .tx.select({ id: salaryComponents.id })
    .from(salaryComponents)
    .where(
      and(
        eq(salaryComponents.orgId, s.actor.orgId),
        eq(salaryComponents.code, terms.payComponent),
        eq(salaryComponents.active, true),
        eq(salaryComponents.paid, true),
      ),
    )
    .orderBy(desc(salaryComponents.revision))
    .limit(1);
  if (!component) throw new ConflictError('errors.incentives.noComponent');
}

/** The person who computed a computed cycle sends it for verification. Needs `incentives.cycle.prepare`. */
export async function sendForVerification(
  s: ScopedSession,
  input: { cycleId: string },
): Promise<void> {
  requirePermission(s, p['incentives.cycle.prepare']);
  const cycle = await cycleRow(s, input.cycleId, { lock: true });
  if (cycle.status !== 'computed') throw new ConflictError('errors.incentives.notComputed');
  if (cycle.preparedBy !== s.actor.userId)
    throw new AccessDeniedError('errors.incentives.stage.onlyComputer');
  if (await isStale(s, cycle)) throw new ConflictError('errors.incentives.stale');
  await assertPeriodUnchanged(s, cycle);
  await refusePayee(s, cycle.id);
  await assertPayable(s, cycle);
  const [open] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, VERIFY_ENTITY),
        eq(approvalRequests.entityId, cycle.id),
        eq(approvalRequests.status, 'pending'),
      ),
    );
  if (open) throw new ConflictError('errors.incentives.alreadySent');
  await submitStage(s, {
    entityType: VERIFY_ENTITY,
    cycleId: cycle.id,
    makerId: s.actor.userId!,
    title: await titleFor(s, cycle, 'Verify incentives'),
  });
  await writeEvent(s, cycle.id, 'sent_for_verification', { from: 'computed', to: 'computed' });
  await s.audit({
    action: 'incentives.cycle.sent_for_verification',
    entityType: AUDIT.cycle,
    entityId: cycle.id,
  });
}

/** Verifies a computed cycle that was sent. Needs `incentives.cycle.verify`. */
export async function verifyCycle(
  s: ScopedSession,
  input: { cycleId: string; comment?: string | undefined },
): Promise<void> {
  requirePermission(s, p['incentives.cycle.verify']);
  const cycle = await cycleRow(s, input.cycleId);
  if (cycle.status !== 'computed') throw new ConflictError('errors.incentives.notComputed');
  refuse('verify', s.actor.userId, cycle);
  const request = await openRequest(s, VERIFY_ENTITY, cycle.id);
  await approveRequest(s, request.id, { comment: input.comment ?? null });
}

/** Approves a verified cycle for payment. Needs `incentives.cycle.approve`. */
export async function approveCycle(
  s: ScopedSession,
  input: { cycleId: string; comment?: string | undefined },
): Promise<void> {
  requirePermission(s, p['incentives.cycle.approve']);
  const cycle = await cycleRow(s, input.cycleId);
  if (cycle.status !== 'verified') throw new ConflictError('errors.incentives.notVerified');
  refuse('approve', s.actor.userId, cycle);
  const request = await openRequest(s, APPROVE_ENTITY, cycle.id);
  await approveRequest(s, request.id, { comment: input.comment ?? null });
}

/** Sends a cycle back to draft with the reason: the verifier, the approver, or (before payment) the approver again. */
export async function sendBackCycle(
  s: ScopedSession,
  input: { cycleId: string; comment: string },
): Promise<void> {
  const comment = input.comment.trim();
  if (comment.length < 3) throw new ValidationError('errors.incentives.commentRequired');
  const cycle = await cycleRow(s, input.cycleId, { lock: true });
  if (cycle.status === 'computed') {
    requirePermission(s, p['incentives.cycle.verify']);
    refuse('verify', s.actor.userId, cycle);
    const request = await openRequest(s, VERIFY_ENTITY, cycle.id);
    await rejectRequest(s, request.id, { comment });
  } else if (cycle.status === 'verified') {
    requirePermission(s, p['incentives.cycle.approve']);
    refuse('approve', s.actor.userId, cycle);
    const request = await openRequest(s, APPROVE_ENTITY, cycle.id);
    await rejectRequest(s, request.id, { comment });
  } else if (cycle.status === 'approved') {
    requirePermission(s, p['incentives.cycle.approve']);
    refuse('approve', s.actor.userId, cycle);
    const [taken] = await trustedSession(s)
      .tx.select({ id: incentiveLines.id })
      .from(incentiveLines)
      .where(
        and(
          eq(incentiveLines.cycleId, cycle.id),
          or(
            isNotNull(incentiveLines.paidRunId),
            isNotNull(incentiveLines.releaseApprovedBy),
            isNotNull(incentiveLines.claimedRef),
          ),
        ),
      )
      .limit(1);
    if (taken) throw new ConflictError('errors.incentives.cannotSendBack');
    await move(s, cycle, 'draft', { sentBackReason: comment }, 'sent_back', comment);
  } else throw new ConflictError('errors.incentives.cannotSendBack');
}

let registered = false;

/** Declares the approval entities of the two stages (idempotent). */
export function registerCycleApprovals(): void {
  if (registered) return;
  registered = true;
  const back =
    (label: string) =>
    async ({
      session,
      trusted,
      request,
      comment,
    }: {
      session: ScopedSession;
      trusted: ScopedSession;
      request: { entityId: string };
      comment: string | null;
    }) => {
      // A request replaced by a fresh one (see submitStage) moves nothing.
      if (comment === RESUBMIT_COMMENT) return;
      const cycle = await cycleRow(trusted, request.entityId, { lock: true });
      await move(
        session,
        cycle,
        'draft',
        { sentBackReason: comment ?? label },
        'sent_back',
        comment,
      );
    };
  defineApprovalEntity({
    entityType: VERIFY_ENTITY,
    subject: 'none',
    noSubjectReason: 'An incentive cycle covers many employees, not one person.',
    systemWithdrawable: true,
    readPermission: p['incentives.cycle.read'],
    onApproved: async ({ session, trusted, request, comment }) => {
      const cycle = await cycleRow(trusted, request.entityId, { lock: true });
      if (cycle.status !== 'computed') throw new ConflictError('errors.incentives.notComputed');
      refuse('verify', session.actor.userId, cycle);
      if (await isStale(trusted, cycle)) throw new ConflictError('errors.incentives.stale');
      await assertPeriodUnchanged(trusted, cycle);
      await refusePayee(session, cycle.id);
      await move(
        session,
        cycle,
        'verified',
        { verifiedBy: session.actor.userId, verifiedAt: new Date() },
        'verified',
        comment,
      );
      // The approval stage: the computer is its maker, the verifier its submitter; both are barred.
      await submitStage(session, {
        entityType: APPROVE_ENTITY,
        cycleId: cycle.id,
        makerId: cycle.preparedBy ?? session.actor.userId!,
        title: await titleFor(session, cycle, 'Approve incentives'),
      });
    },
    onRejected: back('Rejected at verification.'),
    onSentBack: back('Sent back at verification.'),
    onWithdrawn: back('Withdrawn.'),
  });
  defineApprovalEntity({
    entityType: APPROVE_ENTITY,
    subject: 'none',
    noSubjectReason: 'An incentive cycle covers many employees, not one person.',
    systemWithdrawable: true,
    readPermission: p['incentives.cycle.read'],
    onApproved: async ({ session, trusted, request, comment }) => {
      const cycle = await cycleRow(trusted, request.entityId, { lock: true });
      if (cycle.status !== 'verified') throw new ConflictError('errors.incentives.notVerified');
      refuse('approve', session.actor.userId, cycle);
      if (await isStale(trusted, cycle)) throw new ConflictError('errors.incentives.stale');
      await assertPeriodUnchanged(trusted, cycle);
      await refusePayee(session, cycle.id);
      await assertPayable(session, cycle);
      await move(
        session,
        cycle,
        'approved',
        { approvedBy: session.actor.userId, approvedAt: new Date() },
        'approved',
        comment,
      );
    },
    onRejected: back('Rejected at approval.'),
    onSentBack: back('Sent back at approval.'),
    onWithdrawn: back('Withdrawn.'),
  });
}
