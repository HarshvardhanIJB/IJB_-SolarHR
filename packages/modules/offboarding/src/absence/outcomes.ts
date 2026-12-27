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
  resubmitRequest,
  ScopedSession,
  submitForApproval,
  ValidationError,
  withdrawRequestAsSystem,
  type ApprovalOutcomeContext,
} from '@solarhr/core';
import { refuseOwnDecision } from '@solarhr/module-people';
import { ABSENCE_AUDIT, ABSENCE_RETURN_ENTITY } from '../constants';
import { orgToday, require_, requireUser, trustedSession } from '../context';
import { raiseAbsenceExit } from '../cases';
import { longDate } from '../letters';
import { caseRow, liveCaseOf, updateCase } from '../load';
import { offboardingPermissions as p } from '../permissions';
import { noticeProgress } from '../pure/absence';
import { isOwnResignation } from '../pure/stages';
import { addDays, isIsoDate } from '../pure/dates';
import { withdrawPayChoices } from './pay';
import {
  absenceEvent,
  absenceRow,
  absentDays,
  actOn,
  countedServed,
  fileRecord,
  isSentBack,
  leaveAsked,
  noticesOf,
  repliesOf,
  requireKnownDays,
  requireStillAway,
  updateAbsence,
  UnknownDaysError,
} from './shared';
import { enquiryOf } from './enquiry';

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
  const unknown = days.flatMap((d) => (d.state === 'unknown' ? [d.date] : []));
  if (unknown.length > 0) throw new UnknownDaysError('errors.offboarding.daysUnknown', unknown);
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

export const resubmitReturnInput = z.object({ caseId: z.uuid(), returnedOn: date, note });

/**
 * A return that was sent back is amended and sent again: on the same request by whoever proposed
 * it, or, by anyone else who manages the case, as their own proposal in its place.
 */
export async function resubmitReturn(
  s: ScopedSession,
  raw: z.input<typeof resubmitReturnInput>,
): Promise<void> {
  const input = resubmitReturnInput.parse(raw);
  const userId = requireUser(s);
  const row = await sentBackReturn(s, input.caseId);
  if (row.proposedBy !== userId) {
    await closeSentBack(s, row);
    await proposeReturn(s, input);
    return;
  }
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.returnedOn > today || input.returnedOn < row.absentFrom)
    throw new ValidationError('errors.offboarding.badReturnDate');
  await requireDaysDecided(s, row, input.returnedOn);
  await updateAbsence(s, row, { outcomeOn: input.returnedOn, note: input.note?.trim() || null });
  await resubmitRequest(s, row.approvalRequestId!, {
    facts: {
      subjectId: row.personId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
    },
  });
  await absenceEvent(s, row, 'return_resubmitted', { comment: input.note?.trim() || null });
  await s.audit({
    action: 'offboarding.absence.return_resubmitted',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { returnedOn: input.returnedOn },
  });
}

/** The case, locked, whose return the approver sent back, for someone who manages it. */
async function sentBackReturn(s: ScopedSession, caseId: string): Promise<AbsenceCaseRow> {
  const row = await actOn(s, caseId, p['offboarding.absence.decide']);
  if (
    row.stage !== 'deciding' ||
    row.outcome !== 'returned' ||
    !row.approvalRequestId ||
    !(await isSentBack(s, row.approvalRequestId))
  )
    throw new ConflictError('errors.offboarding.notSentBack');
  return row;
}

/** Closes a sent-back request for whoever manages the case now: the case is open again. */
async function closeSentBack(s: ScopedSession, row: AbsenceCaseRow): Promise<void> {
  await withdrawRequestAsSystem(trustedSession(s), row.approvalRequestId!, {
    comment: 'Taken back by HR after it was sent back.',
    causedBy: { entityType: ABSENCE_AUDIT, entityId: row.id },
    closedBy: 'hr',
  });
  await s.audit({
    action: 'offboarding.absence.return_withdrawn',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { outcome: row.outcome },
  });
}

/** A sent-back return is dropped: by whoever manages the case, not only whoever proposed it. */
export async function withdrawReturnProposal(
  s: ScopedSession,
  input: { caseId: string },
): Promise<void> {
  requireUser(s);
  await closeSentBack(s, await sentBackReturn(s, input.caseId));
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
  const file = await fileRecord(s, row, {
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
  return file.documentId;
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
  // Nothing about the case is left waiting for anyone.
  await withdrawPayChoices(s, row);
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

/** Sent back, the request stays: the case waits for it to be amended and sent again. */
const returnSentBack = async (context: ApprovalOutcomeContext): Promise<void> => {
  const row = await absenceRow(context.trusted, context.request.entityId, { lock: true });
  if (row.stage === 'deciding')
    await absenceEvent(context.session, row, 'return_sent_back', { comment: context.comment });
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
    // Closed by the system when another exit ends the case first.
    systemWithdrawable: true,
    onApproved: returnApproved,
    onRejected: returnRefused,
    onSentBack: returnSentBack,
    onWithdrawn: returnRefused,
  });
}

export const proposeAbsenceExitInput = z.object({
  caseId: z.uuid(),
  outcome: z.enum(['resigned', 'abandoned']),
  /** For a resignation not sent from the sign-in: the reply or letter it rests on. */
  replyId: z.uuid().nullish(),
  /** The last working day, confirmed by whoever proposes; with a reason when changed. */
  lastDay: date.nullish(),
  lastDayReason: z.string().trim().max(300).nullish(),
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
    input.outcome === 'resigned' && live && isOwnResignation(live) && live.stage !== 'proposed'
      ? live
      : null;
  let cited: { id: string; receivedOn: string } | null = null;
  if (input.outcome === 'resigned' && !theirs) {
    const found = (await repliesOf(s, row.id)).find((r) => r.id === input.replyId);
    if (!found) throw new ConflictError('errors.offboarding.resignationNotRecorded');
    cited = found;
    if (cited.receivedOn < row.absentFrom || cited.receivedOn > today)
      throw new ValidationError('errors.offboarding.badResignationDate');
  }
  if (input.outcome === 'abandoned') {
    const progress = noticeProgress(row.noticePlan, await noticesOf(s, row.id), today);
    if (!progress.complete) throw new ConflictError('errors.offboarding.noticesIncomplete');
    await requireStillAway(s, row.personId, row.absentFrom, today);
    // Where the policy holds a domestic enquiry, it is on record first.
    if (row.terms.enquiry === 'required' && !(await enquiryOf(s, row)))
      throw new ConflictError('errors.offboarding.enquiryNeeded');
  } else if (input.outcome === 'resigned' && !theirs)
    // Recorded by HR for someone away: nothing is decided while a day of the absence is unknown.
    await requireKnownDays(s, row.personId, row.absentFrom, addDays(today, -1));
  // Their own resignation has its own dates; any other exit needs the day confirmed here.
  const lastDay = theirs ? null : (input.lastDay ?? null);
  const why = input.lastDayReason?.trim() || null;
  if (!theirs) {
    if (!lastDay || lastDay > today) throw new ValidationError('errors.offboarding.lastDayNeeded');
    // Services cannot be said to have ended before a day the person attended.
    if (lastDay < row.lastAttendedOn) throw new ValidationError('errors.offboarding.lastDayEarly');
    if (lastDay !== row.lastAttendedOn && (why?.length ?? 0) < 3)
      throw new ValidationError('errors.offboarding.lastDayReason');
  }
  const exitCaseId =
    theirs?.id ??
    (await raiseAbsenceExit(s, {
      personId: row.personId,
      reason: input.outcome === 'resigned' ? 'resignation' : 'abandonment',
      lastDay: lastDay!,
    }));
  if (theirs) {
    // One approved before the case was linked keeps the count as it stands at linking.
    const approved = theirs.stage === 'approved' || theirs.stage === 'left';
    await updateCase(s, theirs, {
      noticeByAttendance: true,
      ...(approved
        ? {
            noticeServedAtApproval: await countedServed(s, {
              personId: theirs.personId,
              from: theirs.noticeStart,
              to: theirs.approvedLastDay!,
            }),
          }
        : {}),
    });
  }
  const pending = await updateAbsence(s, row, {
    stage: 'deciding',
    outcome: input.outcome,
    outcomeOn: theirs?.raisedOn ?? cited?.receivedOn ?? null,
    note: input.note?.trim() || null,
    proposedBy: userId,
    exitCaseId,
    confirmedLastDay: lastDay,
    lastDayReason: lastDay && lastDay !== row.lastAttendedOn ? why : null,
    resignationReplyId: cited?.id ?? null,
  });
  await absenceEvent(s, row, `${input.outcome}_proposed`, { comment: pending.note });
  await s.audit({
    action: 'offboarding.absence.exit_proposed',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    before: { stage: 'open' },
    after: {
      stage: 'deciding',
      outcome: input.outcome,
      exitCaseId,
      lastDay: lastDay ?? undefined,
      lastDayChanged: !!lastDay && lastDay !== row.lastAttendedOn,
    },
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
    else {
      await close(s, row, 'superseded', 'Another exit of the person was approved.', {
        exitCaseId: exit.id,
      });
      await withdrawReturn(s, row, exit.id);
    }
    if (abandoned || exit.reason === 'resignation') await withdrawReturn(s, row, exit.id);
  }
}

/** A return still waiting for approval on a case another exit has closed. */
async function withdrawReturn(
  s: ScopedSession,
  row: AbsenceCaseRow,
  exitCaseId: string,
): Promise<void> {
  if (row.outcome !== 'returned' || !row.approvalRequestId) return;
  await withdrawRequestAsSystem(trustedSession(s), row.approvalRequestId, {
    comment: 'Closed: another exit of the person was approved.',
    causedBy: { entityType: 'offboarding.exit_case', entityId: exitCaseId },
  });
}

/** The live case of an employment, if any: what an exit's approval must take into account. */
export async function liveAbsenceOf(
  s: ScopedSession,
  employmentId: string,
): Promise<AbsenceCaseRow | null> {
  const [row] = await liveCases(s, employmentId);
  return row ?? null;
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
