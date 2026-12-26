import { z } from 'zod';
import { and, eq, inArray } from '@solarhr/db/orm';
import {
  absenceCases,
  users,
  ABSENCE_LIVE_STAGES,
  type AbsenceCaseRow,
  type ExitCaseRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  ConflictError,
  defineApprovalEntity,
  getFieldCipher,
  hasPermission,
  rejectRequest,
  ScopedSession,
  submitForApproval,
  ValidationError,
  type ApprovalOutcomeContext,
} from '@solarhr/core';
import { refuseOwnDecision } from '@solarhr/module-people';
import { ABSENCE_AUDIT, ABSENCE_RETURN_ENTITY } from '../constants';
import { orgToday, require_, requireUser, trustedSession } from '../context';
import { raiseAbsenceExit } from '../cases';
import { longDate } from '../letters';
import { caseRow, liveCaseOf } from '../load';
import { offboardingPermissions as p } from '../permissions';
import { noticeProgress } from '../pure/absence';
import { addDays, isIsoDate } from '../pure/dates';
import {
  absenceEvent,
  absenceRow,
  absentDays,
  actOn,
  fileRecord,
  leaveAsked,
  noticesOf,
  repliesOf,
  updateAbsence,
} from './shared';

/*
 * How a case ends, each proposed by HR and approved by a second person. Returned to work: every
 * absent day must already be approved leave or loss of pay, through the leave and loss-of-pay paths
 * that exist. Resigned or services ended for abandonment: an ordinary exit is raised, dated the
 * last day the person attended, and goes through its own approval, clearance and settlement; the
 * case closes when that exit is approved and opens again if it is refused.
 */

const date = z.string().refine(isIsoDate);
const note = z.string().trim().max(1000).nullish();

export const proposeReturnInput = z.object({ caseId: z.uuid(), returnedOn: date, note });

export async function proposeReturn(
  s: ScopedSession,
  raw: z.input<typeof proposeReturnInput>,
): Promise<void> {
  const input = proposeReturnInput.parse(raw);
  const userId = requireUser(s);
  const row = await actOn(s, input.caseId, p['offboarding.absence.decide']);
  if (row.stage !== 'open') throw new ConflictError('errors.offboarding.absenceNotOpen');
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.returnedOn > today || input.returnedOn < row.absentFrom)
    throw new ValidationError('errors.offboarding.badReturnDate');
  await requireDaysDecided(s, row, input.returnedOn);
  const pending = await updateAbsence(s, row, {
    stage: 'deciding',
    outcome: 'returned',
    outcomeOn: input.returnedOn,
    note: input.note?.trim() || null,
    proposedBy: userId,
  });
  const request = await s.tx.transaction((inner) =>
    submitForApproval(new ScopedSession(inner, s.actor, getFieldCipher()), {
      entityType: ABSENCE_RETURN_ENTITY,
      entityId: row.id,
      makerId: userId,
      title: 'Return from absence',
      facts: {
        subjectId: row.personId,
        legalEntityId: row.legalEntityId,
        departmentId: row.departmentId,
      },
    }),
  );
  await updateAbsence(s, pending, { approvalRequestId: request.id });
  await absenceEvent(s, row, 'return_proposed', { comment: pending.note });
  await s.audit({
    action: 'offboarding.absence.return_proposed',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    before: { stage: 'open' },
    after: { stage: 'deciding', outcome: 'returned', returnedOn: input.returnedOn },
  });
}

/** Every absent day before the day of return is approved leave or loss of pay. */
async function requireDaysDecided(
  s: ScopedSession,
  row: AbsenceCaseRow,
  returnedOn: string,
): Promise<void> {
  const to = addDays(returnedOn, -1);
  const days = await absentDays(s, row.personId, row.absentFrom, to);
  if (days.some((d) => d.state === 'undecided'))
    throw new ConflictError('errors.offboarding.daysUndecided');
  const asked = await leaveAsked(s, row.personId, row.absentFrom, to);
  if (asked.some((l) => l.status !== 'approved'))
    throw new ConflictError('errors.offboarding.leaveWaiting');
}

export const decideReturnInput = z.object({
  caseId: z.uuid(),
  action: z.enum(['approve', 'reject']),
  comment: note,
});

export async function decideReturn(
  s: ScopedSession,
  raw: z.input<typeof decideReturnInput>,
): Promise<void> {
  const input = decideReturnInput.parse(raw);
  requireUser(s);
  require_(s, p['offboarding.absence.approve']);
  const row = await absenceRow(s, input.caseId);
  if (row.stage !== 'deciding' || row.outcome !== 'returned' || !row.approvalRequestId)
    throw new ConflictError('errors.offboarding.notPending');
  const comment = input.comment?.trim() || null;
  // The engine refuses anyone not assigned, and whoever proposed it.
  if (input.action === 'approve') await approveRequest(s, row.approvalRequestId, { comment });
  else await rejectRequest(s, row.approvalRequestId, { comment });
}

/** The written record of a decision, in the person's file for HR. */
async function decisionRecord(
  s: ScopedSession,
  row: AbsenceCaseRow,
  what: string,
  on: string,
): Promise<string> {
  const names = await trustedSession(s)
    .tx.select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        inArray(
          users.id,
          [row.proposedBy, s.actor.userId].filter((x): x is string => !!x),
        ),
      ),
    );
  const name = (id: string | null) => names.find((n) => n.id === id)?.name ?? '—';
  return fileRecord(s, row, {
    title: 'Decision on an absence',
    fileName: `absence-decision-${on}.txt`,
    text: [
      what,
      `Absent from ${longDate(row.absentFrom)}; last attended on ${longDate(row.lastAttendedOn)}.`,
      `Proposed by ${name(row.proposedBy)}, approved by ${name(s.actor.userId)} on ${longDate(on)}.`,
      '',
    ].join('\n'),
    forPerson: false,
  });
}

async function close(
  s: ScopedSession,
  row: AbsenceCaseRow,
  stage: 'returned' | 'resigned' | 'abandoned' | 'superseded',
  what: string,
  patch: Partial<typeof absenceCases.$inferInsert> = {},
): Promise<void> {
  const today = await orgToday(s.tx, s.actor.orgId);
  const documentId = await decisionRecord(s, row, what, today);
  await updateAbsence(s, row, { ...patch, stage, closedOn: today });
  await absenceEvent(s, row, stage, { documentId });
  await s.audit({
    action: `offboarding.absence.${stage}`,
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    before: { stage: row.stage },
    after: { stage },
  });
}

async function reopen(s: ScopedSession, row: AbsenceCaseRow): Promise<void> {
  await updateAbsence(s, row, {
    stage: 'open',
    outcome: null,
    outcomeOn: null,
    proposedBy: null,
    approvalRequestId: null,
    exitCaseId: null,
  });
  await absenceEvent(s, row, 'reopened');
  await s.audit({
    action: 'offboarding.absence.reopened',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    before: { stage: row.stage, outcome: row.outcome },
    after: { stage: 'open' },
  });
}

async function returnApproved(context: ApprovalOutcomeContext): Promise<void> {
  const { session, trusted, request } = context;
  const row = await absenceRow(trusted, request.entityId, { lock: true });
  await refuseOwnDecision(context, row.personId, 'errors.offboarding.ownDecision');
  if (!hasPermission(session.actor, p['offboarding.absence.approve']))
    throw new AccessDeniedError('errors.offboarding.notApprover');
  if (row.stage !== 'deciding' || row.outcome !== 'returned')
    throw new ConflictError('errors.offboarding.notPending');
  // Checked again: a loss of pay may have been taken back since it was proposed.
  await requireDaysDecided(trusted, row, row.outcomeOn!);
  await close(session, row, 'returned', `Returned to work on ${longDate(row.outcomeOn!)}.`);
}

const returnRefused = async (context: ApprovalOutcomeContext): Promise<void> => {
  const row = await absenceRow(context.trusted, context.request.entityId, { lock: true });
  if (row.stage === 'deciding' && row.outcome === 'returned') await reopen(context.session, row);
};

let registered = false;
export function registerAbsenceApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: ABSENCE_RETURN_ENTITY,
    subject: 'person',
    readPermission: p['offboarding.absence.read'],
    hiddenFromSubject: true,
    onApproved: returnApproved,
    onRejected: returnRefused,
    onSentBack: returnRefused,
    onWithdrawn: returnRefused,
  });
}

export const proposeAbsenceExitInput = z.object({
  caseId: z.uuid(),
  outcome: z.enum(['resigned', 'abandoned']),
  /** The day the resignation was received. */
  resignedOn: date.nullish(),
  note,
});

export async function proposeAbsenceExit(
  s: ScopedSession,
  raw: z.input<typeof proposeAbsenceExitInput>,
): Promise<{ exitCaseId: string }> {
  const input = proposeAbsenceExitInput.parse(raw);
  const userId = requireUser(s);
  const row = await actOn(s, input.caseId, p['offboarding.absence.decide']);
  if (row.stage !== 'open') throw new ConflictError('errors.offboarding.absenceNotOpen');
  const today = await orgToday(s.tx, s.actor.orgId);
  const standing = await liveCaseOf(s, row.employmentId);
  const live = standing ? await caseRow(s, standing.id) : null;
  // A resignation the person sent from their own sign-in stands as it is: it is linked, not doubled.
  const theirs =
    input.outcome === 'resigned' && live?.reason === 'resignation' && live.stage !== 'proposed'
      ? live
      : null;
  let resignedOn: string | null = null;
  if (input.outcome === 'resigned') {
    resignedOn = theirs?.raisedOn ?? input.resignedOn ?? null;
    if (!resignedOn || resignedOn > today || resignedOn < row.absentFrom)
      throw new ValidationError('errors.offboarding.badResignationDate');
    if (!theirs && (await repliesOf(s, row.id)).length === 0)
      throw new ConflictError('errors.offboarding.resignationNotRecorded');
  } else {
    const progress = noticeProgress(row.noticePlan, await noticesOf(s, row.id), today);
    if (!progress.complete) throw new ConflictError('errors.offboarding.noticesIncomplete');
  }
  const exitCaseId =
    theirs?.id ??
    (await raiseAbsenceExit(s, {
      personId: row.personId,
      reason: input.outcome === 'resigned' ? 'resignation' : 'abandonment',
      lastDay: row.lastAttendedOn,
    }));
  const pending = await updateAbsence(s, row, {
    stage: 'deciding',
    outcome: input.outcome,
    outcomeOn: resignedOn,
    note: input.note?.trim() || null,
    proposedBy: userId,
    exitCaseId,
  });
  await absenceEvent(s, row, `${input.outcome}_proposed`, { comment: pending.note });
  await s.audit({
    action: 'offboarding.absence.exit_proposed',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    before: { stage: 'open' },
    after: { stage: 'deciding', outcome: input.outcome, exitCaseId },
  });
  // Their own resignation may have been approved already, by a second person then.
  if (theirs && (theirs.stage === 'approved' || theirs.stage === 'left'))
    await close(s, pending, 'resigned', 'Resigned.');
  return { exitCaseId };
}

async function liveCases(s: ScopedSession, employmentId: string): Promise<AbsenceCaseRow[]> {
  return trustedSession(s)
    .tx.select()
    .from(absenceCases)
    .where(
      and(
        eq(absenceCases.orgId, s.actor.orgId),
        eq(absenceCases.employmentId, employmentId),
        inArray(absenceCases.stage, [...ABSENCE_LIVE_STAGES]),
      ),
    )
    .for('update');
}

/** An exit was approved: a case waiting on it ends as proposed; any other case gives way. */
export async function absenceExitApproved(s: ScopedSession, exit: ExitCaseRow): Promise<void> {
  for (const row of await liveCases(s, exit.employmentId)) {
    const abandoned = exit.reason === 'abandonment';
    if (abandoned || exit.reason === 'resignation')
      await close(
        s,
        row,
        abandoned ? 'abandoned' : 'resigned',
        abandoned
          ? `Services ended for abandonment; last working day ${longDate(exit.approvedLastDay!)}.`
          : `Resigned; last working day ${longDate(exit.approvedLastDay!)}.`,
        { exitCaseId: exit.id, outcome: abandoned ? 'abandoned' : 'resigned' },
      );
    else
      await close(s, row, 'superseded', 'Another exit of the person was approved.', {
        exitCaseId: exit.id,
      });
  }
}

/** An exit was refused or taken back before approval: a case waiting on it is open again. */
export async function absenceExitRefused(s: ScopedSession, exitCaseId: string): Promise<void> {
  const [row] = await trustedSession(s)
    .tx.select()
    .from(absenceCases)
    .where(
      and(
        eq(absenceCases.orgId, s.actor.orgId),
        eq(absenceCases.exitCaseId, exitCaseId),
        eq(absenceCases.stage, 'deciding'),
      ),
    )
    .for('update');
  if (row) await reopen(s, row);
}
