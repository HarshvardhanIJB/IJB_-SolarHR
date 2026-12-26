import { z } from 'zod';
import { and, eq } from '@solarhr/db/orm';
import { EXIT_RELEASES, exitCaseChanges, type ExitCaseChangeRow, settlements } from '@solarhr/db';
import { attendedNotice } from '@solarhr/module-settlements';
import {
  AccessDeniedError,
  changeExitAccess,
  ConflictError,
  defineApprovalEntity,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  ScopedSession,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  type ApprovalOutcomeContext,
} from '@solarhr/core';
import { refuseOwnDecision } from '@solarhr/module-people';
import {
  assertReversible,
  cancelSettlementFor,
  endFor,
  reopenFor,
  reversalProblem,
  settleFor,
  writeTypedExit,
} from './apply';
import { AUDIT, CHANGE_ENTITY } from './constants';
import { can, orgToday, requireUser, trustedSession } from './context';
import { requireInScope } from './cases';
import {
  caseRow,
  event,
  pendingChangeOf,
  personUser,
  settlementOf,
  updateCase,
  personToTell,
  refuseFutureDeath,
  RowMoved,
  whileMoving,
} from './load';
import { refuseUnpaidInLieu } from './notice-choices';
import { exitEvents, notifyQuietly } from './notify';
import { offboardingPermissions as p } from './permissions';
import { isIsoDate } from './pure/dates';
import { releaseProblem, type Release } from './pure/notice';
import { changeBlock, isOwnResignation } from './pure/stages';

/*
 * After approval and before the last working day, a withdrawal or a new last working day needs an
 * approval of its own (`offboarding.change`): the person may ask for their own resignation, HR for
 * any exit in scope. Nothing can change once the settlement is beyond a draft. Each refusal of the
 * modules involved is turned into words (apply.ts) both when asked and when approved.
 */

export const changeInput = z.object({
  caseId: z.uuid(),
  kind: z.enum(['withdraw', 'change_date']),
  newLastDay: z.string().refine(isIsoDate).nullish(),
  release: z.enum(EXIT_RELEASES).nullish(),
  releaseReason: z.string().trim().max(300).nullish(),
  reason: z.string().trim().min(3).max(500),
});

/** Whether the actor may ask for a change of this case: its own resignation, or HR in scope. */
async function mayAsk(s: ScopedSession, row: Awaited<ReturnType<typeof caseRow>>, userId: string) {
  const own = (await personUser(s, row.personId)) === userId;
  if (own) {
    if (!isOwnResignation(row) || !can(s, p['offboarding.exit.own'])) throw new NotFoundError();
    return;
  }
  await requireInScope(s, row, p['offboarding.case.raise']);
}

export async function requestChange(
  s: ScopedSession,
  raw: z.input<typeof changeInput>,
): Promise<{ id: string }> {
  const input = changeInput.parse(raw);
  const userId = requireUser(s);
  const row = await caseRow(s, input.caseId, { lock: true });
  await mayAsk(s, row, userId);
  const today = await orgToday(s.tx, s.actor.orgId);
  const settlement = await settlementOf(s, row.settlementId);
  const block = changeBlock({
    stage: row.stage,
    today,
    lastDay: row.approvedLastDay,
    settlementStatus: settlement?.status ?? null,
    pendingChange: (await pendingChangeOf(s, row.id)) !== null,
  });
  if (block) throw new ConflictError(`errors.offboarding.${block}`);
  let newLastDay: string | null = null;
  let releaseKind: Release | null = null;
  if (input.kind === 'change_date') {
    // The dates of an exit from an absence case are the case's: withdraw it instead.
    if (row.noticeUnserved) throw new ValidationError('errors.offboarding.absenceLastDay');
    if (!input.newLastDay || input.newLastDay === row.approvedLastDay)
      throw new ValidationError('errors.offboarding.badDate');
    if (input.newLastDay < today) throw new ValidationError('errors.offboarding.lastDayPassed');
    newLastDay = input.newLastDay;
    refuseFutureDeath(row.reason, newLastDay, today);
    releaseKind = (input.release ?? 'none') as Release;
    const problem = releaseProblem({
      reason: row.reason,
      noticeStart: row.noticeStart,
      requiredDays: row.noticeRequiredDays,
      lastDay: newLastDay,
      release: releaseKind,
      releaseReason: input.releaseReason ?? null,
    });
    if (problem) throw new ValidationError(`errors.offboarding.${problem}`);
    await refuseUnpaidInLieu(s, releaseKind, row.reason, newLastDay);
  }
  // Said at once rather than at the approver's desk: the same checks run again when approved.
  assertReversible(await reversalProblem(s, row, newLastDay));
  const [change] = await trustedSession(s)
    .tx.insert(exitCaseChanges)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      kind: input.kind,
      newLastDay,
      release: releaseKind,
      releaseReason: releaseKind && releaseKind !== 'none' ? input.releaseReason!.trim() : null,
      reason: input.reason,
      requestedBy: userId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
    })
    .returning();
  const request = await s.tx.transaction((inner) =>
    submitForApproval(new ScopedSession(inner, s.actor, getFieldCipher()), {
      entityType: CHANGE_ENTITY,
      entityId: change!.id,
      makerId: userId,
      title: input.kind === 'withdraw' ? 'Exit withdrawal' : 'New last working day',
      facts: {
        subjectId: row.personId,
        legalEntityId: row.legalEntityId,
        departmentId: row.departmentId,
      },
    }),
  );
  await trustedSession(s)
    .tx.update(exitCaseChanges)
    .set({ approvalRequestId: request.id })
    .where(eq(exitCaseChanges.id, change!.id));
  await event(s, row, input.kind === 'withdraw' ? 'withdrawal_asked' : 'date_change_asked', {
    comment: input.reason,
  });
  await s.audit({
    action: 'offboarding.change.requested',
    entityType: AUDIT.change,
    entityId: change!.id,
    after: { kind: input.kind, newLastDay },
    metadata: { caseId: row.id },
  });
  return { id: change!.id };
}

/** Whoever asked takes the request back before it is decided. */
export async function withdrawChange(s: ScopedSession, changeId: string): Promise<void> {
  const userId = requireUser(s);
  const [change] = await trustedSession(s)
    .tx.select()
    .from(exitCaseChanges)
    .where(and(eq(exitCaseChanges.orgId, s.actor.orgId), eq(exitCaseChanges.id, changeId)));
  if (!change || change.requestedBy !== userId) throw new NotFoundError();
  if (change.status !== 'pending' || !change.approvalRequestId)
    throw new ConflictError('errors.offboarding.notPending');
  await withdrawRequest(s, change.approvalRequestId);
}

async function changeRow(s: ScopedSession, id: string): Promise<ExitCaseChangeRow> {
  const [row] = await trustedSession(s)
    .tx.select()
    .from(exitCaseChanges)
    .where(and(eq(exitCaseChanges.orgId, s.actor.orgId), eq(exitCaseChanges.id, id)))
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * The case, locked for a change that touches its settlement: the settlement row is locked first.
 * Which settlement that is was read before the case was locked, so it is compared again. Lock order:
 * see the LOCK ORDER comment in settlements/src/gates.ts.
 */
async function lockForChange(s: ScopedSession, caseId: string) {
  return whileMoving(s, async () => {
    const peek = await caseRow(s, caseId);
    if (peek.settlementId)
      await trustedSession(s)
        .tx.select({ id: settlements.id })
        .from(settlements)
        .where(and(eq(settlements.orgId, s.actor.orgId), eq(settlements.id, peek.settlementId)))
        .for('update');
    const row = await caseRow(s, caseId, { lock: true });
    if (row.settlementId !== peek.settlementId) throw new RowMoved();
    return row;
  });
}

/**
 * Takes back what an approved exit did: the settlement draft is cancelled, the employment end the
 * case recorded is taken back, the checklist is closed, and any access already changed is restored
 * by core's one account function.
 */
async function applyWithdrawal(s: ScopedSession, caseId: string, why: string): Promise<void> {
  const row = await lockForChange(s, caseId);
  const lastDay = row.approvedLastDay!;
  assertReversible(await reversalProblem(s, row, null));
  await cancelSettlementFor(s, row, why);
  await reopenFor(s, row, lastDay);
  await writeTypedExit(s, row.employmentId, null);
  await restoreAccess(s, row);
  await updateCase(s, row, { stage: 'withdrawn', settlementId: null });
}

/**
 * Puts back what the exit changed on the login (withdrawn, or the employment reopened), and only
 * that; what was changed by hand since is left and said on the case.
 */
export async function restoreAccess(
  s: ScopedSession,
  row: Awaited<ReturnType<typeof caseRow>>,
): Promise<void> {
  const userId = await personUser(s, row.personId);
  let skipped: string[] = [];
  if (row.accessState !== 'staff' && userId && row.accessRecord)
    skipped = (
      await changeExitAccess(s.tx, s.actor, {
        mode: 'restore',
        userId,
        record: row.accessRecord,
      })
    ).skipped;
  if (row.accessState === 'staff' && !row.accessProblem) return;
  await updateCase(s, row, {
    accessState: 'staff',
    accessUntil: null,
    accessRecord: null,
    accessProblem: skipped.length > 0 ? 'changed_by_hand' : null,
  });
}

async function applyNewDate(
  s: ScopedSession,
  caseId: string,
  change: ExitCaseChangeRow,
): Promise<void> {
  let row = await lockForChange(s, caseId);
  const oldDay = row.approvedLastDay!;
  const newDay = change.newLastDay!;
  assertReversible(await reversalProblem(s, row, newDay));
  refuseFutureDeath(row.reason, newDay, await orgToday(s.tx, s.actor.orgId));
  await refuseUnpaidInLieu(s, (change.release ?? 'none') as Release, row.reason, newDay);
  await cancelSettlementFor(s, row, 'New last working day');
  // An end cannot be moved later in place: it is taken back, then recorded on the new day.
  if (newDay > oldDay) await reopenFor(s, row, oldDay);
  await endFor(s, row, newDay);
  const releaseKind = (change.release ?? 'none') as Release;
  row = await updateCase(s, row, {
    // A new last day is a new notice period: its count is taken and kept at this approval.
    ...(row.noticeByAttendance
      ? {
          noticeServedAtApproval: (
            await attendedNotice(s, {
              personId: row.personId,
              from: row.noticeStart,
              to: newDay,
            })
          ).served,
        }
      : {}),
    approvedLastDay: newDay,
    release: releaseKind,
    releaseReason: releaseKind === 'none' ? null : change.releaseReason,
    settlementId: null,
  });
  await settleFor(s, row, newDay, releaseKind);
}

async function onApproved(context: ApprovalOutcomeContext): Promise<void> {
  const { session } = context;
  const change = await changeRow(context.trusted, context.request.entityId);
  await refuseOwnDecision(context, change.personId, 'errors.offboarding.ownDecision');
  if (!hasPermission(session.actor, p['offboarding.case.approve']))
    throw new AccessDeniedError('errors.offboarding.notApprover');
  if (change.status !== 'pending') throw new ConflictError('errors.offboarding.notPending');
  const row = await caseRow(session, change.caseId);
  const today = await orgToday(session.tx, session.actor.orgId);
  const block = changeBlock({
    stage: row.stage,
    today,
    lastDay: row.approvedLastDay,
    settlementStatus: (await settlementOf(session, row.settlementId))?.status ?? null,
    pendingChange: false,
  });
  if (block) throw new ConflictError(`errors.offboarding.${block}`);
  if (change.kind === 'withdraw') await applyWithdrawal(session, row.id, change.reason);
  else await applyNewDate(session, row.id, change);
  await trustedSession(session)
    .tx.update(exitCaseChanges)
    .set({ status: 'approved', decidedBy: session.actor.userId, decidedAt: new Date() })
    .where(eq(exitCaseChanges.id, change.id));
  await event(
    session,
    row,
    change.kind === 'withdraw' ? 'withdrawn_after_approval' : 'date_changed',
    {
      comment: change.newLastDay,
    },
  );
  await session.audit({
    action: 'offboarding.change.approved',
    entityType: AUDIT.change,
    entityId: change.id,
    before: { lastDay: row.approvedLastDay, stage: row.stage },
    after:
      change.kind === 'withdraw'
        ? { stage: 'withdrawn' }
        : { lastDay: change.newLastDay, stage: row.stage },
    metadata: { caseId: row.id },
  });
  await notifyQuietly(
    session,
    exitEvents.changed,
    [await personToTell(session, row)],
    { outcome: 'approved' },
    '/staff/me/exit',
  );
}

const closeChange =
  (status: 'rejected' | 'withdrawn') =>
  async (context: ApprovalOutcomeContext): Promise<void> => {
    const change = await changeRow(context.trusted, context.request.entityId);
    if (status === 'rejected')
      await refuseOwnDecision(context, change.personId, 'errors.offboarding.ownDecision');
    if (change.status !== 'pending') return;
    await trustedSession(context.session)
      .tx.update(exitCaseChanges)
      .set({ status, decidedBy: context.session.actor.userId, decidedAt: new Date() })
      .where(eq(exitCaseChanges.id, change.id));
    await context.session.audit({
      action: `offboarding.change.${status}`,
      entityType: AUDIT.change,
      entityId: change.id,
      after: { status },
      metadata: { caseId: change.caseId },
    });
  };

let registered = false;
export function registerChangeApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: CHANGE_ENTITY,
    subject: 'person',
    readPermission: p['offboarding.case.read'],
    onApproved,
    onRejected: closeChange('rejected'),
    // A change sent back is closed: whoever asked asks again with what was missing.
    onSentBack: closeChange('rejected'),
    onWithdrawn: closeChange('withdrawn'),
  });
}

/** The case a change request belongs to (the inbox knows only the change). */
export async function caseOfChange(s: ScopedSession, changeId: string): Promise<string> {
  const userId = requireUser(s);
  const [row] = await trustedSession(s)
    .tx.select({ caseId: exitCaseChanges.caseId, requestedBy: exitCaseChanges.requestedBy })
    .from(exitCaseChanges)
    .where(and(eq(exitCaseChanges.orgId, s.actor.orgId), eq(exitCaseChanges.id, changeId)));
  if (!row) throw new NotFoundError();
  // Whoever asked for the change, or someone who reads that case.
  if (row.requestedBy !== userId)
    await requireInScope(s, await caseRow(s, row.caseId), p['offboarding.case.read']);
  return row.caseId;
}
