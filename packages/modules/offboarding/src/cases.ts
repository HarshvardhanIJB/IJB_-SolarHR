import { z } from 'zod';
import { and, eq } from '@solarhr/db/orm';
import { exitCases, type ExitCaseRow, EXIT_RELEASES } from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  ConflictError,
  defineApprovalEntity,
  getFieldCipher,
  getVisibleRequest,
  hasPermission,
  NotFoundError,
  rejectRequest,
  resubmitRequest,
  ScopedSession,
  sendBackRequest,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  type ApprovalOutcomeContext,
  withdrawRequestAsSystem,
  getRequestDetail,
} from '@solarhr/core';
import { refuseOwnDecision } from '@solarhr/module-people';
import { SEPARATION_REASONS } from '@solarhr/payroll';
import { changeAccess } from './account';
import { absenceExitApproved, absenceExitRefused, liveAbsenceOf } from './absence/outcomes';
import { recordedEnquiry } from './absence/enquiry';
import { countedServed, requireKnownDays, requireStillAway } from './absence/shared';
import { createChecklist, endFor, payrollClosed, settleFor } from './apply';
import { now } from './clock';
import { AUDIT, RESIGNATION_ENTITY, SEPARATION_ENTITY, TERMINATION_ENTITY } from './constants';
import { casesResource, can, myPersonId, orgToday, requireUser, trustedSession } from './context';
import {
  caseRow,
  event,
  gradeNoticeDays,
  inSavepoint,
  leavesNoAdministrator,
  liveCaseOf,
  liveJob,
  personToTell,
  personUser,
  refuseFutureDeath,
  updateCase,
  lockWithRequest,
  setAsideOf,
} from './load';
import { refuseUnpaidInLieu } from './notice-choices';
import { exitEvents, notifyQuietly } from './notify';
import { offboardingPermissions as p } from './permissions';
import { addDays, isIsoDate } from './pure/dates';
import { NO_NOTICE_REASONS, noticeEnds, releaseProblem, type Release } from './pure/notice';
import { HR_REASONS, isOwnResignation, SENSITIVE_REASONS, shownToPerson } from './pure/stages';

/*
 * Raising and deciding an exit (OFF-01). A resignation is raised by the employee, accepted by their
 * reporting manager and approved by HR (the route is data: workflow `offboarding.resignation`). An
 * exit HR records (termination, retrenchment, dismissal, contract end, retirement, death,
 * disablement) is approved by someone else holding `offboarding.case.approve` (workflow
 * `offboarding.separation`). The engine keeps the person, and whoever raised it, off every step.
 */

const release = z.enum(EXIT_RELEASES);
const date = z.string().refine(isIsoDate);
const text = (max: number) => z.string().trim().max(max);

/** Taking a set-aside request up again: the last day is confirmed or typed anew, and why. */
export const resumeInput = z.object({
  caseId: z.uuid(),
  reason: z.string().max(1000),
  lastDay: date,
  release: release.default('none'),
  releaseReason: text(300).nullish(),
});

/** The rule of every reason HR gives for ending or reviving a request (as for a proposal). */
function reasonGiven(raw: string | null | undefined): string {
  const reason = raw?.trim() ?? '';
  if (reason.length < 3 || reason.length > 300)
    throw new ValidationError('errors.offboarding.reasonRequired');
  return reason;
}

export const resignInput = z.object({
  /** Asked-for last day; the notice end when omitted. */
  lastDay: date.optional(),
  note: text(1000).optional(),
  /** An earlier day than the notice end needs a reason (early release at the person's request). */
  releaseReason: text(300).optional(),
});

export const raiseInput = z.object({
  personId: z.uuid(),
  reason: z.enum(HR_REASONS),
  noticeStart: date,
  lastDay: date,
  release: release.default('none'),
  releaseReason: text(300).nullish(),
  note: text(1000).nullish(),
  /** A case the worker proposed (contract end, retirement) that this raises. */
  proposalId: z.uuid().nullish(),
});

export const decideInput = z.object({
  caseId: z.uuid(),
  action: z.enum(['approve', 'reject', 'send_back']),
  comment: text(1000).nullish(),
  /** The approver's last working day (HR's step); the asked-for one when omitted. */
  lastDay: date.nullish(),
  release: release.nullish(),
  releaseReason: text(300).nullish(),
  noticeServedSeen: z.number().int().min(0).nullish(),
});

/** Two raises at once: the second meets the one-open-case index and is told so. */
async function oneOpenCase<T>(insert: PromiseLike<T>): Promise<T> {
  try {
    return await insert;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; constraint?: string } }).cause;
    if (cause?.code === '23505' && cause.constraint === 'exit_cases_live_uq')
      throw new ConflictError('errors.offboarding.caseOpen');
    if (cause?.code === '23505' && cause.constraint === 'exit_cases_set_aside_uq')
      throw new ConflictError('errors.offboarding.setAsideWaiting');
    throw error;
  }
}

const reasonOk = (r: string) => (SEPARATION_REASONS as readonly string[]).includes(r);

async function submit(
  s: ScopedSession,
  entityType: string,
  row: ExitCaseRow,
  title: string,
  makerId: string = s.actor.userId!,
): Promise<string> {
  const request = await s.tx.transaction((inner) =>
    submitForApproval(new ScopedSession(inner, s.actor, getFieldCipher()), {
      entityType,
      entityId: row.id,
      makerId,
      title,
      facts: {
        subjectId: row.personId,
        legalEntityId: row.legalEntityId,
        departmentId: row.departmentId,
      },
    }),
  );
  return request.id;
}

function checkRelease(input: Parameters<typeof releaseProblem>[0]): void {
  const problem = releaseProblem(input);
  if (problem) throw new ValidationError(`errors.offboarding.${problem}`);
}

/**
 * The request HR raised that stands and that its person cannot see: locked, for it to step aside
 * for their resignation. A case they can see is a refusal; one decided meanwhile is no longer here.
 */
async function hiddenRequest(s: ScopedSession, caseId: string): Promise<ExitCaseRow | null> {
  const row = await lockWithRequest(s, caseId);
  if (row.stage === 'approved' || row.stage === 'left')
    throw new ConflictError('errors.offboarding.alreadyLeaving');
  if (row.stage !== 'pending' && row.stage !== 'sent_back') return null;
  if (shownToPerson(row)) throw new ConflictError('errors.offboarding.caseOpen');
  return row;
}

/**
 * Links the request that stepped aside to the resignation and closes its approval. Only its maker
 * may withdraw a request, so the system closes this one; it stays hidden from its subject. All of
 * it is written as the system's, with the resignation as the cause: the person did not act on a
 * request they cannot see.
 */
async function closeSetAside(
  s: ScopedSession,
  aside: ExitCaseRow,
  resignationId: string,
): Promise<void> {
  const system = trustedSession(s);
  await updateCase(system, aside, { setAsideByCaseId: resignationId });
  // An absence case waiting on the request that stepped aside is open again.
  await absenceExitRefused(system, aside.id);
  if (aside.approvalRequestId)
    await withdrawRequestAsSystem(system, aside.approvalRequestId, {
      comment: 'Set aside: the person resigned.',
      causedBy: { entityType: AUDIT.case, entityId: resignationId },
    });
  await event(system, aside, 'set_aside', { restricted: true });
  await system.audit({
    action: 'offboarding.exit.set_aside',
    entityType: AUDIT.case,
    entityId: aside.id,
    before: { stage: aside.stage },
    after: { stage: 'set_aside' },
    metadata: { causedByEntityType: AUDIT.case, causedByEntityId: resignationId },
  });
}

/**
 * A request already set aside, when the person resigns again after an earlier resignation no longer
 * stood: it now waits beside this one, and HR is told of this one.
 */
async function linkSetAside(
  s: ScopedSession,
  employmentId: string,
  resignationId: string,
  today: string,
): Promise<void> {
  const system = trustedSession(s);
  for (const aside of await setAsideOf(s, employmentId)) {
    await updateCase(system, aside, { setAsideByCaseId: resignationId, setAsideOn: today });
    await event(system, aside, 'set_aside', { restricted: true });
    await system.audit({
      action: 'offboarding.exit.set_aside',
      entityType: AUDIT.case,
      entityId: aside.id,
      before: { resignation: aside.setAsideByCaseId },
      after: { resignation: resignationId },
      metadata: { causedByEntityType: AUDIT.case, causedByEntityId: resignationId },
    });
  }
}

/**
 * The last approval of a resignation waits while a request about the same person is set aside: it
 * is withdrawn, or the resignation no longer stands and the request is taken up again, so that a
 * dismissal is never escaped by a quick approval. Whoever cannot see that request is only told
 * someone else decides.
 */
async function refuseWhileSetAside(s: ScopedSession, row: ExitCaseRow): Promise<void> {
  const [aside] = await setAsideOf(s, row.employmentId);
  if (!aside) return;
  const sees =
    can(s, p['offboarding.case.read']) &&
    (await s.allows(casesResource, p['offboarding.case.read'], {
      orgId: s.actor.orgId,
      legalEntityId: aside.legalEntityId,
      departmentId: aside.departmentId,
      personId: aside.personId,
    }));
  throw new ConflictError(
    sees ? 'errors.offboarding.setAsideOpen' : 'errors.offboarding.anotherDecides',
  );
}

/**
 * Whoever withdrew a request set aside for a resignation does not also approve that resignation:
 * ending a dismissal and letting the person go on their own takes two people. A later resignation
 * of theirs is another matter.
 */
async function refuseWhoWithdrewSetAside(s: ScopedSession, row: ExitCaseRow): Promise<void> {
  const userId = s.actor.userId;
  if (!userId) return;
  const [mine] = await trustedSession(s)
    .tx.select({ id: exitCases.id })
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, s.actor.orgId),
        eq(exitCases.stage, 'withdrawn'),
        // Only a request that was set aside keeps its link once withdrawn.
        eq(exitCases.setAsideByCaseId, row.id),
        eq(exitCases.updatedBy, userId),
      ),
    )
    .limit(1);
  if (mine) throw new ConflictError('errors.offboarding.withdrewSetAside');
}

/**
 * HR takes a set-aside request up again, once the resignation no longer stands. It is months or
 * days old by then, so it passes every check a new one passes, on the person's job as it is now.
 */
export async function resumeExit(
  s: ScopedSession,
  raw: z.input<typeof resumeInput>,
): Promise<void> {
  const input = resumeInput.parse(raw);
  const userId = requireUser(s);
  const row = await caseRow(s, input.caseId, { lock: true });
  await requireInScope(s, row, p['offboarding.case.raise']);
  const subjectUser = await personUser(s, row.personId);
  if (subjectUser === userId) throw new ConflictError('errors.offboarding.ownExit');
  if (row.stage !== 'set_aside') throw new ConflictError('errors.offboarding.notSetAside');
  // An exit that came from an absence rests on the case's replies and on the person still being
  // away: it is proposed from the case again, where both are looked at afresh.
  if (row.noticeUnserved) throw new ConflictError('errors.offboarding.proposeFromCase');
  const reason = reasonGiven(input.reason);
  const today = await orgToday(s.tx, s.actor.orgId);
  const job = await liveJob(s, row.personId, today);
  if (job.employmentId !== row.employmentId)
    throw new ConflictError('errors.offboarding.employmentChanged');
  if (job.endDate) throw new ConflictError('errors.offboarding.alreadyLeaving');
  // The seat may have moved since: HR's reach is over where the person sits now.
  const seat = { legalEntityId: job.legalEntityId, departmentId: job.departmentId };
  await requireInScope(s, { ...row, ...seat }, p['offboarding.case.raise']);
  refuseFutureDeath(row.reason, input.lastDay, today);
  const noNotice = (NO_NOTICE_REASONS as readonly string[]).includes(row.reason);
  const noticeStart = noNotice ? input.lastDay : row.noticeStart;
  const required = noNotice ? 0 : await gradeNoticeDays(s, job.gradeCode, noticeStart);
  checkRelease({
    reason: row.reason,
    noticeStart,
    requiredDays: required,
    lastDay: input.lastDay,
    release: input.release,
    releaseReason: input.releaseReason ?? null,
  });
  await refuseUnpaidInLieu(s, input.release, row.reason, input.lastDay);
  if (noNotice && input.lastDay < job.startDate)
    throw new ValidationError('errors.offboarding.beforeSeat');
  if (row.reason !== 'death' && (await payrollClosed(s, row.personId, input.lastDay)))
    throw new ConflictError('errors.offboarding.lastDayPaid');
  // A proposal nobody raised gives way, as it does to a resignation; anything else stands.
  const standing = await liveCaseOf(s, row.employmentId);
  if (standing && standing.stage !== 'proposed')
    throw new ConflictError('errors.offboarding.resignationOpen');
  if (standing) await supersedeProposal(s, standing.id);
  const resumed = await oneOpenCase(
    updateCase(s, row, {
      ...seat,
      stage: 'pending',
      setAsideByCaseId: null,
      setAsideOn: null,
      approvedLastDay: null,
      decidedAt: null,
      personUserId: subjectUser,
      noticeStart,
      noticeRequiredDays: required,
      proposedLastDay: input.lastDay,
      release: input.release,
      releaseReason: input.release === 'none' ? null : input.releaseReason!.trim(),
    }),
  );
  const sensitive = (SENSITIVE_REASONS as readonly string[]).includes(row.reason);
  const requestId = await submit(
    s,
    sensitive ? TERMINATION_ENTITY : SEPARATION_ENTITY,
    resumed,
    `Exit: ${job.personName}`,
    // Whoever raised it stays its maker, so neither they nor whoever resumes it can approve it.
    row.raisedBy ?? userId,
  );
  await updateCase(s, resumed, { approvalRequestId: requestId });
  await event(s, row, 'resumed', { comment: reason, restricted: true });
  await s.audit({
    action: 'offboarding.exit.resumed',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { stage: 'set_aside' },
    after: { stage: 'pending', lastDay: input.lastDay },
    metadata: { reason },
  });
}

/**
 * The daily job's proposal gives way to the person's own resignation. It is closed, not deleted,
 * and may be proposed again should the resignation not stand.
 */
async function supersedeProposal(s: ScopedSession, caseId: string): Promise<void> {
  const proposal = await caseRow(s, caseId, { lock: true });
  if (proposal.stage !== 'proposed') throw new ConflictError('errors.offboarding.caseOpen');
  await updateCase(s, proposal, { stage: 'dismissed', proposalKey: null });
  await event(s, proposal, 'superseded', { restricted: true });
  await s.audit({
    action: 'offboarding.exit.superseded',
    entityType: AUDIT.case,
    entityId: proposal.id,
    before: { stage: 'proposed' },
    after: { stage: 'dismissed' },
  });
}

/** The employee resigns: notice from today, the grade policy's days, last day the notice end. */
export async function resign(
  s: ScopedSession,
  raw: z.input<typeof resignInput>,
): Promise<{ id: string }> {
  const input = resignInput.parse(raw);
  const userId = requireUser(s);
  if (!can(s, p['offboarding.exit.own'])) throw new AccessDeniedError();
  const personId = await myPersonId(s);
  if (!personId) throw new NotFoundError('errors.offboarding.noEmployment');
  const attempt = () =>
    inSavepoint(s, 'offboarding_resign', () => raiseResignation(s, input, userId, personId));
  try {
    return await attempt();
  } catch (error) {
    // A case HR raised or took up again may have committed between reading and writing. Read again,
    // once: a hidden one then steps aside, and only one the person can see refuses them.
    if (!(error instanceof ConflictError)) throw error;
    // The raise paths' words would name a request the person cannot see: theirs name none.
    if (error.code === 'errors.offboarding.setAsideWaiting')
      throw new ConflictError('errors.offboarding.notSent');
    if (error.code !== 'errors.offboarding.caseOpen') throw error;
    return attempt();
  }
}

async function raiseResignation(
  s: ScopedSession,
  input: z.output<typeof resignInput>,
  userId: string,
  personId: string,
): Promise<{ id: string }> {
  const today = await orgToday(s.tx, s.actor.orgId);
  const job = await liveJob(s, personId, today);
  if (job.endDate) throw new ConflictError('errors.offboarding.alreadyLeaving');
  // Nothing the person cannot see refuses their resignation: a proposal nobody raised gives way,
  // and a request waiting for approval steps aside. Anything they can see stands.
  const standing = await liveCaseOf(s, job.employmentId);
  const hidden =
    standing && standing.stage !== 'proposed' ? await hiddenRequest(s, standing.id) : null;
  const required = await gradeNoticeDays(s, job.gradeCode, today);
  const lastDay = input.lastDay ?? noticeEnds(today, required);
  const early = lastDay < noticeEnds(today, required) && required > 0;
  const releaseKind: Release = early ? 'early_release' : 'none';
  checkRelease({
    reason: 'resignation',
    noticeStart: today,
    requiredDays: required,
    lastDay,
    release: releaseKind,
    releaseReason: input.releaseReason ?? null,
  });
  if (standing?.stage === 'proposed') await supersedeProposal(s, standing.id);
  // Out of the way first: one case per employment is live at a time.
  if (hidden)
    await oneOpenCase(
      updateCase(trustedSession(s), hidden, { stage: 'set_aside', setAsideOn: today }),
    );
  const [row] = await oneOpenCase(
    trustedSession(s)
      .tx.insert(exitCases)
      .values({
        orgId: s.actor.orgId,
        personId,
        employmentId: job.employmentId,
        personUserId: userId,
        reason: 'resignation',
        origin: 'employee',
        stage: 'pending',
        raisedOn: today,
        raisedBy: userId,
        noticeRequiredDays: required,
        noticeStart: today,
        proposedLastDay: lastDay,
        release: releaseKind,
        releaseReason: early ? input.releaseReason!.trim() : null,
        note: input.note?.trim() || null,
        legalEntityId: job.legalEntityId,
        departmentId: job.departmentId,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning(),
  );
  if (hidden) await closeSetAside(s, hidden, row!.id);
  else await linkSetAside(s, job.employmentId, row!.id, today);
  const requestId = await submit(s, RESIGNATION_ENTITY, row!, `Resignation: ${job.personName}`);
  await updateCase(s, row!, { approvalRequestId: requestId });
  await event(s, row!, 'raised');
  await s.audit({
    action: 'offboarding.exit.raised',
    entityType: AUDIT.case,
    entityId: row!.id,
    after: { stage: 'pending', lastDay },
  });
  return { id: row!.id };
}

/** HR records an exit (or raises one the worker proposed). The person sees nothing until approved. */
export async function raiseExit(
  s: ScopedSession,
  raw: z.input<typeof raiseInput>,
): Promise<{ id: string }> {
  const input = raiseInput.parse(raw);
  const userId = requireUser(s);
  if (!can(s, p['offboarding.case.raise'])) throw new AccessDeniedError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const job = await liveJob(
    s,
    input.personId,
    input.noticeStart < today ? input.noticeStart : today,
  );
  const allowed = await s.allows(casesResource, p['offboarding.case.raise'], {
    orgId: s.actor.orgId,
    legalEntityId: job.legalEntityId,
    departmentId: job.departmentId,
    personId: input.personId,
  });
  if (!allowed) throw new NotFoundError();
  const subjectUser = await personUser(s, input.personId);
  if (subjectUser === userId) throw new ConflictError('errors.offboarding.ownExit');
  if (job.endDate) throw new ConflictError('errors.offboarding.alreadyLeaving');
  refuseFutureDeath(input.reason, input.lastDay, today);
  const noNotice = (NO_NOTICE_REASONS as readonly string[]).includes(input.reason);
  const required = noNotice ? 0 : await gradeNoticeDays(s, job.gradeCode, input.noticeStart);
  checkRelease({
    reason: input.reason,
    noticeStart: input.noticeStart,
    requiredDays: required,
    lastDay: input.lastDay,
    release: input.release,
    releaseReason: input.releaseReason ?? null,
  });
  await refuseUnpaidInLieu(s, input.release, input.reason, input.lastDay);
  if (noNotice && input.lastDay < job.startDate)
    throw new ValidationError('errors.offboarding.beforeSeat');
  const values = {
    reason: input.reason,
    stage: 'pending',
    raisedOn: today,
    raisedBy: userId,
    personUserId: subjectUser,
    noticeRequiredDays: required,
    noticeStart: noNotice ? input.lastDay : input.noticeStart,
    proposedLastDay: input.lastDay,
    release: input.release,
    releaseReason: input.release === 'none' ? null : input.releaseReason!.trim(),
    note: input.note?.trim() || null,
    legalEntityId: job.legalEntityId,
    departmentId: job.departmentId,
    updatedBy: userId,
  } as const;
  // One request is set aside at a time: a second would have nowhere to go when they resign again.
  if ((await setAsideOf(s, job.employmentId)).length > 0)
    throw new ConflictError('errors.offboarding.setAsideWaiting');
  let row: ExitCaseRow;
  if (input.proposalId) {
    const proposal = await caseRow(s, input.proposalId, { lock: true });
    if (proposal.stage !== 'proposed' || proposal.employmentId !== job.employmentId)
      throw new ConflictError('errors.offboarding.notProposed');
    row = await updateCase(s, proposal, { ...values, origin: 'proposed' });
  } else {
    if (await liveCaseOf(s, job.employmentId))
      throw new ConflictError('errors.offboarding.caseOpen');
    [row] = (await oneOpenCase(
      trustedSession(s)
        .tx.insert(exitCases)
        .values({
          ...values,
          orgId: s.actor.orgId,
          personId: input.personId,
          employmentId: job.employmentId,
          origin: 'hr',
          createdBy: userId,
        })
        .returning(),
    )) as [ExitCaseRow];
  }
  // A termination, retrenchment or dismissal must not reach its person before it is decided: its
  // own entity type asks the engine to hide it from them (`hiddenFromSubject`).
  const sensitive = (SENSITIVE_REASONS as readonly string[]).includes(input.reason);
  const requestId = await submit(
    s,
    sensitive ? TERMINATION_ENTITY : SEPARATION_ENTITY,
    row,
    `Exit: ${job.personName}`,
  );
  await updateCase(s, row, { approvalRequestId: requestId });
  await event(s, row, 'raised', { comment: values.note, restricted: true });
  await s.audit({
    action: 'offboarding.exit.raised',
    entityType: AUDIT.case,
    entityId: row.id,
    after: { stage: 'pending', lastDay: input.lastDay },
  });
  return { id: row.id };
}

/**
 * The exit an absence case raises: a resignation that arrived, or services ended for abandonment.
 * Dated the last day the person attended, with no day of notice served; approved like any exit HR
 * records. The absence module has checked who may propose it and that the case allows it.
 */
export async function raiseAbsenceExit(
  s: ScopedSession,
  input: {
    personId: string;
    reason: 'resignation' | 'abandonment';
    lastDay: string;
  },
): Promise<string> {
  const userId = requireUser(s);
  if (!can(s, p['offboarding.case.raise'])) throw new AccessDeniedError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const job = await liveJob(s, input.personId, today);
  const allowed = await s.allows(casesResource, p['offboarding.case.raise'], {
    orgId: s.actor.orgId,
    legalEntityId: job.legalEntityId,
    departmentId: job.departmentId,
    personId: input.personId,
  });
  if (!allowed) throw new NotFoundError();
  if (job.endDate) throw new ConflictError('errors.offboarding.alreadyLeaving');
  if (input.lastDay < job.startDate) throw new ValidationError('errors.offboarding.beforeSeat');
  if ((await setAsideOf(s, job.employmentId)).length > 0)
    throw new ConflictError('errors.offboarding.setAsideWaiting');
  const required = await gradeNoticeDays(s, job.gradeCode, input.lastDay);
  const standing = await liveCaseOf(s, job.employmentId);
  if (standing && standing.stage !== 'proposed')
    throw new ConflictError('errors.offboarding.caseOpen');
  if (standing) await supersedeProposal(s, standing.id);
  const [row] = (await oneOpenCase(
    trustedSession(s)
      .tx.insert(exitCases)
      .values({
        orgId: s.actor.orgId,
        personId: input.personId,
        employmentId: job.employmentId,
        personUserId: await personUser(s, input.personId),
        reason: input.reason,
        origin: 'hr',
        stage: 'pending',
        raisedOn: today,
        raisedBy: userId,
        noticeRequiredDays: required,
        noticeStart: input.lastDay,
        proposedLastDay: input.lastDay,
        noticeUnserved: true,
        legalEntityId: job.legalEntityId,
        departmentId: job.departmentId,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning(),
  )) as [ExitCaseRow];
  const sensitive = (SENSITIVE_REASONS as readonly string[]).includes(input.reason);
  const requestId = await submit(
    s,
    sensitive ? TERMINATION_ENTITY : SEPARATION_ENTITY,
    row,
    `Exit: ${job.personName}`,
  );
  await updateCase(s, row, { approvalRequestId: requestId });
  await event(s, row, 'raised', { restricted: true });
  await s.audit({
    action: 'offboarding.exit.raised',
    entityType: AUDIT.case,
    entityId: row.id,
    after: { stage: 'pending', lastDay: input.lastDay },
  });
  return row.id;
}

/** Who raised a case, as the engine sees it (the maker of its request). */
const raiserOf = (row: ExitCaseRow) => row.raisedBy;

/**
 * Whether the caller has anything to do with a case: they raised it, it is about them, they hold a
 * right over exit cases, or its approval request is shown to them (its approvers and their
 * delegates). Anyone else is told "not found" before the case's stage is looked at, so the answer
 * says nothing about a case they may not see.
 */
async function tiedTo(s: ScopedSession, row: ExitCaseRow, userId: string): Promise<boolean> {
  if (raiserOf(row) === userId) return true;
  const rights = [
    p['offboarding.case.raise'],
    p['offboarding.case.approve'],
    p['offboarding.case.read'],
  ];
  if (rights.some((right) => can(s, right))) return true;
  if ((await personUser(s, row.personId)) === userId) return true;
  if (!row.approvalRequestId) return false;
  try {
    await getVisibleRequest(s, row.approvalRequestId);
    return true;
  } catch (error) {
    if (error instanceof NotFoundError) return false;
    throw error;
  }
}

/** Sends a case back after "send back", with a new last working day if wanted. */
export async function resubmitExit(
  s: ScopedSession,
  raw: {
    caseId: string;
    lastDay?: string | null | undefined;
    releaseReason?: string | null | undefined;
    note?: string | null | undefined;
  },
): Promise<void> {
  const userId = requireUser(s);
  const row = await lockWithRequest(s, raw.caseId);
  if (raiserOf(row) !== userId) throw new NotFoundError();
  if (row.stage !== 'sent_back' || !row.approvalRequestId)
    throw new ConflictError('errors.offboarding.notSentBack');
  const lastDay = raw.lastDay ?? row.proposedLastDay;
  if (!isIsoDate(lastDay)) throw new ValidationError('errors.offboarding.badDate');
  refuseFutureDeath(row.reason, lastDay, await orgToday(s.tx, s.actor.orgId));
  // An exit from an absence case keeps the case's dates and has no notice to release.
  if (row.noticeUnserved && lastDay !== row.proposedLastDay)
    throw new ValidationError('errors.offboarding.absenceLastDay');
  const early =
    row.noticeRequiredDays > 0 && lastDay < noticeEnds(row.noticeStart, row.noticeRequiredDays);
  const releaseKind: Release = row.noticeUnserved
    ? 'none'
    : row.reason === 'resignation'
      ? early
        ? 'early_release'
        : 'none'
      : (row.release as Release);
  const releaseReason = raw.releaseReason ?? row.releaseReason;
  if (!row.noticeUnserved)
    checkRelease({
      reason: row.reason,
      noticeStart: row.noticeStart,
      requiredDays: row.noticeRequiredDays,
      lastDay,
      release: releaseKind,
      releaseReason,
    });
  await refuseUnpaidInLieu(s, releaseKind, row.reason, lastDay);
  await updateCase(s, row, {
    stage: 'pending',
    proposedLastDay: lastDay,
    release: releaseKind,
    releaseReason: releaseKind === 'none' ? null : releaseReason,
    note: raw.note === undefined ? row.note : raw.note?.trim() || null,
  });
  await resubmitRequest(s, row.approvalRequestId, {
    facts: {
      subjectId: row.personId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
    },
  });
  await event(s, row, 'resubmitted');
}

/**
 * The raiser takes back an exit not yet approved (a resignation is withdrawn freely). A set-aside
 * request has no approval to take back: anyone who raises exits in scope may end it, saying why.
 */
export async function withdrawExit(
  s: ScopedSession,
  caseId: string,
  why?: string | null,
): Promise<void> {
  const userId = requireUser(s);
  const row = await lockWithRequest(s, caseId);
  if (!(await tiedTo(s, row, userId))) throw new NotFoundError();
  if (row.stage === 'set_aside') {
    await requireInScope(s, row, p['offboarding.case.raise']);
    if ((await personUser(s, row.personId)) === userId)
      throw new ConflictError('errors.offboarding.ownExit');
    const reason = reasonGiven(why);
    await updateCase(s, row, { stage: 'withdrawn', decidedAt: new Date(), setAsideOn: null });
    await absenceExitRefused(s, row.id);
    await event(s, row, 'withdrawn', { comment: reason, restricted: true });
    await s.audit({
      action: 'offboarding.exit.withdrawn',
      entityType: AUDIT.case,
      entityId: row.id,
      before: { stage: 'set_aside' },
      after: { stage: 'withdrawn' },
      metadata: { reason },
    });
    return;
  }
  if (raiserOf(row) !== userId) throw new NotFoundError();
  if (!['pending', 'sent_back'].includes(row.stage) || !row.approvalRequestId)
    throw new ConflictError('errors.offboarding.notWithdrawable');
  await withdrawRequest(s, row.approvalRequestId);
}

/** HR dismisses a case the worker proposed (the contract is renewed, the date is wrong). */
export async function dismissProposal(
  s: ScopedSession,
  input: { caseId: string; reason: string },
): Promise<void> {
  requireUser(s);
  if (!can(s, p['offboarding.case.raise'])) throw new AccessDeniedError();
  const row = await caseRow(s, input.caseId, { lock: true });
  await requireInScope(s, row, p['offboarding.case.raise']);
  if ((await personUser(s, row.personId)) === s.actor.userId)
    throw new ConflictError('errors.offboarding.ownExit');
  if (row.stage !== 'proposed') throw new ConflictError('errors.offboarding.notProposed');
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 300)
    throw new ValidationError('errors.offboarding.reasonRequired');
  await updateCase(s, row, { stage: 'dismissed' });
  await event(s, row, 'dismissed', { comment: reason });
  await s.audit({
    action: 'offboarding.exit.dismissed',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { stage: 'proposed' },
    after: { stage: 'dismissed' },
  });
}

/**
 * HR closes a resignation that was sent back and left there, with a reason its person reads in the
 * request's trail and is told. The same whether or not anything is set aside beside it, so that the
 * person sees one thing; how long to wait first is HR's judgement.
 */
export async function closeSentBack(
  s: ScopedSession,
  input: { caseId: string; reason: string },
): Promise<void> {
  const userId = requireUser(s);
  if (!can(s, p['offboarding.case.raise'])) throw new AccessDeniedError();
  const row = await lockWithRequest(s, input.caseId);
  await requireInScope(s, row, p['offboarding.case.raise']);
  if ((await personUser(s, row.personId)) === userId)
    throw new ConflictError('errors.offboarding.ownExit');
  if (!isOwnResignation(row) || row.stage !== 'sent_back' || !row.approvalRequestId)
    throw new ConflictError('errors.offboarding.notCloseable');
  const reason = reasonGiven(input.reason);
  // The case first, so that the approval's `onWithdrawn` finds nothing to do and the trail says one
  // thing: HR closed it. Its maker is the person, so the system closes the request.
  await updateCase(s, row, { stage: 'withdrawn', decidedAt: new Date() });
  await absenceExitRefused(s, row.id);
  await withdrawRequestAsSystem(trustedSession(s), row.approvalRequestId, {
    comment: reason,
    causedBy: { entityType: AUDIT.case, entityId: row.id },
    closedBy: 'hr',
  });
  await event(s, row, 'closed_by_hr', { comment: reason });
  await s.audit({
    action: 'offboarding.exit.closed',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { stage: 'sent_back' },
    after: { stage: 'withdrawn' },
    metadata: { reason },
  });
  await notifyQuietly(
    s,
    exitEvents.closed,
    [await personToTell(s, row)],
    { reason },
    '/staff/me/exit',
  );
}

export async function requireInScope(
  s: ScopedSession,
  row: ExitCaseRow,
  permission: string,
): Promise<void> {
  // Without the right at all: said as that. Out of the right's scope: the case is not there.
  if (!can(s, permission)) throw new AccessDeniedError();
  const ok = await s.allows(casesResource, permission, {
    orgId: s.actor.orgId,
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    personId: row.personId,
  });
  if (!ok) throw new NotFoundError();
}

/**
 * The approver decides on the case's screen. HR's step may set the agreed last working day (and a
 * release with its reason) as part of what it approves; a manager accepting a resignation passes
 * none. The engine refuses the person, whoever raised it, and anyone not assigned.
 */
export async function decideExit(
  s: ScopedSession,
  raw: z.input<typeof decideInput>,
): Promise<void> {
  const input = decideInput.parse(raw);
  const userId = requireUser(s);
  const row = await lockWithRequest(s, input.caseId);
  if (!(await tiedTo(s, row, userId))) throw new NotFoundError();
  if (row.stage !== 'pending' || !row.approvalRequestId)
    throw new ConflictError('errors.offboarding.notPending');
  const comment = input.comment?.trim() || null;
  if (input.action === 'reject') {
    await rejectRequest(s, row.approvalRequestId, { comment });
    return;
  }
  if (input.action === 'send_back') {
    if (!comment) throw new ValidationError('errors.offboarding.commentRequired');
    await sendBackRequest(s, row.approvalRequestId, { comment });
    return;
  }
  if (row.noticeUnserved && input.lastDay && input.lastDay !== row.proposedLastDay)
    throw new ValidationError('errors.offboarding.absenceLastDay');
  // The count of notice served that was on the approver's screen is the one they approve.
  // Only for whoever the engine would let decide: what follows can name days, or confirm a count.
  if (
    input.noticeServedSeen != null &&
    !(await getRequestDetail(s, row.approvalRequestId)).can.decide
  )
    throw new AccessDeniedError('errors.offboarding.notApprover');
  const shownFor = row.approvedLastDay ?? row.proposedLastDay;
  if (
    input.noticeServedSeen != null &&
    (!input.lastDay || input.lastDay === shownFor) &&
    (await servedNow(s, row, shownFor)) !== input.noticeServedSeen
  )
    throw new ConflictError('errors.offboarding.noticeChanged');
  // How notice is treated after an absence is the company's absence policy, never the approver's
  // choice on the screen.
  if (row.noticeUnserved && input.release && input.release !== 'none')
    throw new ValidationError('errors.offboarding.absenceRelease');
  if (input.lastDay && !row.noticeUnserved) {
    if (!hasPermission(s.actor, p['offboarding.case.approve']))
      throw new AccessDeniedError('errors.offboarding.notApprover');
    refuseFutureDeath(row.reason, input.lastDay, await orgToday(s.tx, s.actor.orgId));
    const releaseKind = (input.release ?? 'none') as Release;
    checkRelease({
      reason: row.reason,
      noticeStart: row.noticeStart,
      requiredDays: row.noticeRequiredDays,
      lastDay: input.lastDay,
      release: releaseKind,
      releaseReason: input.releaseReason ?? null,
      counted:
        row.reason === 'resignation' &&
        (row.noticeByAttendance || !!(await liveAbsenceOf(s, row.employmentId))),
    });
    await refuseUnpaidInLieu(s, releaseKind, row.reason, input.lastDay);
    await updateCase(s, row, {
      approvedLastDay: input.lastDay,
      release: releaseKind,
      releaseReason: releaseKind === 'none' ? null : input.releaseReason!.trim(),
    });
  }
  await approveRequest(s, row.approvalRequestId, { comment });
}

const servedNow = (s: ScopedSession, row: ExitCaseRow, lastDay: string) =>
  countedServed(s, { personId: row.personId, from: row.noticeStart, to: lastDay });

// ---------------------------------------------------------------------------------------------
// Approval handlers

async function refuseSubject(context: ApprovalOutcomeContext): Promise<ExitCaseRow> {
  const row = await caseRow(context.trusted, context.request.entityId, { lock: true });
  await refuseOwnDecision(context, row.personId, 'errors.offboarding.ownDecision');
  return row;
}

/**
 * The exit is approved: the employment ends on the agreed last working day (the seat is vacant
 * from the next day), the checklist is copied from the policy, the settlement is opened with what
 * the case knows, and the person is told.
 */
async function onApproved(context: ApprovalOutcomeContext): Promise<void> {
  const { session } = context;
  const row = await refuseSubject(context);
  if (!hasPermission(session.actor, p['offboarding.case.approve']))
    throw new AccessDeniedError('errors.offboarding.notApprover');
  if (row.stage !== 'pending') throw new ConflictError('errors.offboarding.notPending');
  if (!reasonOk(row.reason)) throw new ConflictError('errors.offboarding.badReason');
  const lastDay = row.approvedLastDay ?? row.proposedLastDay;
  if (row.reason === 'resignation') {
    await refuseWhileSetAside(session, row);
    await refuseWhoWithdrewSetAside(session, row);
  }
  await refuseUnpaidInLieu(session, row.release as Release, row.reason, lastDay);
  // A death is recorded whoever it is: there is no role to hand over first.
  if (row.reason !== 'death' && (await leavesNoAdministrator(session, row.personId, lastDay)))
    throw new ConflictError('errors.offboarding.onlyAdministrator');
  refuseFutureDeath(row.reason, lastDay, await orgToday(session.tx, session.actor.orgId));
  // Not for a death: the record must be approved, and the settlement says what payroll paid. Nor for
  // a person who stopped coming: the months since are expected to have been run, and what they paid
  // is taken into account by the settlement.
  if (
    row.reason !== 'death' &&
    !row.noticeUnserved &&
    (await payrollClosed(session, row.personId, lastDay))
  )
    throw new ConflictError('errors.offboarding.lastDayPaid');
  const inAbsence = await liveAbsenceOf(session, row.employmentId);
  // A person seen again is not ended for abandonment, however complete the notices were.
  if (row.reason === 'abandonment') {
    if (!inAbsence || inAbsence.exitCaseId !== row.id)
      throw new ConflictError('errors.offboarding.notPending');
    await requireStillAway(
      session,
      row.personId,
      inAbsence.absentFrom,
      await orgToday(session.tx, session.actor.orgId),
    );
  }
  // A resignation HR recorded for them, looked at again: no day of the absence left unknown.
  if (row.reason === 'resignation' && row.noticeUnserved && inAbsence?.exitCaseId === row.id)
    await requireKnownDays(
      session,
      row.personId,
      inAbsence.absentFrom,
      addDays(await orgToday(session.tx, session.actor.orgId), -1),
    );
  // Whoever proposed how the absence ends is not its second person, even by another route.
  if (inAbsence?.exitCaseId === row.id && inAbsence.proposedBy === session.actor.userId)
    throw new ConflictError('errors.offboarding.proposedAbsence');
  // Nor is whoever recorded the domestic enquiry the person who decides on it.
  if (
    row.reason === 'abandonment' &&
    inAbsence &&
    (await recordedEnquiry(session, inAbsence.id, session.actor.userId))
  )
    throw new ConflictError('errors.offboarding.enquiryRecorder');
  await endFor(session, row, lastDay);
  // A resignation during an absence: only days attended or on leave were notice served, counted as
  // they stand now and kept.
  const counted =
    row.reason === 'resignation' && !row.noticeUnserved && (!!inAbsence || row.noticeByAttendance);
  let approved = await updateCase(session, row, {
    ...(counted
      ? {
          noticeByAttendance: true,
          noticeServedAtApproval: await servedNow(session, row, lastDay),
        }
      : {}),
    stage: 'approved',
    approvedLastDay: lastDay,
    approvedBy: session.actor.userId,
    decidedAt: new Date(),
  });
  const today = await orgToday(session.tx, session.actor.orgId);
  await createChecklist(session, approved, today);
  if (row.reason === 'death') {
    // The sign-in of someone who died is closed now, whatever roles they hold, not when the daily
    // job next runs.
    const access = await changeAccess(session, approved, lastDay, today, now());
    delete access.failed;
    approved = await updateCase(session, approved, access);
  }
  await absenceExitApproved(session, approved);
  approved = await settleFor(session, approved, lastDay, approved.release as Release);
  await event(session, approved, 'approved', { comment: context.comment });
  await session.audit({
    action: 'offboarding.exit.approved',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { stage: 'pending' },
    after: {
      stage: 'approved',
      lastDay,
      settlementOpened: approved.settlementId !== null,
    },
  });
  await notifyQuietly(
    session,
    exitEvents.approved,
    [await personToTell(session, row)],
    { lastDay },
    '/staff/me/exit',
  );
}

const settle =
  (stage: 'rejected' | 'sent_back' | 'withdrawn') =>
  async (context: ApprovalOutcomeContext): Promise<void> => {
    const { session, trusted, request } = context;
    // Turning an exit down says why, from whichever screen or call it comes. Thrown here, the
    // decision is rolled back with it.
    if (stage === 'rejected' && !context.comment?.trim()) {
      throw new ValidationError('errors.approvals.commentRequired');
    }
    const row =
      stage === 'withdrawn'
        ? await caseRow(trusted, request.entityId, { lock: true })
        : await refuseSubject(context);
    if (!['pending', 'sent_back'].includes(row.stage)) return;
    await updateCase(trusted, row, { stage, decidedAt: stage === 'sent_back' ? null : new Date() });
    // Refused or taken back: an absence case waiting on this exit is open again.
    if (stage !== 'sent_back') await absenceExitRefused(session, row.id);
    await event(session, row, stage, {
      comment: context.comment,
      restricted: !isOwnResignation(row),
    });
    await session.audit({
      action: `offboarding.exit.${stage}`,
      entityType: AUDIT.case,
      entityId: row.id,
      before: { stage: row.stage },
      after: { stage },
    });
    if (isOwnResignation(row) && stage !== 'withdrawn')
      await notifyQuietly(
        session,
        exitEvents.decided,
        [await personToTell(session, row)],
        { outcome: stage === 'rejected' ? 'not accepted' : 'sent back' },
        '/staff/me/exit',
      );
  };

let registered = false;
export function registerExitApprovals(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: RESIGNATION_ENTITY,
    subject: 'person',
    readPermission: p['offboarding.case.read'],
    // HR closes one left sent back (closeSentBack).
    systemWithdrawable: true,
    onApproved,
    onRejected: settle('rejected'),
    onSentBack: settle('sent_back'),
    onWithdrawn: settle('withdrawn'),
  });
  defineApprovalEntity({
    entityType: TERMINATION_ENTITY,
    subject: 'person',
    readPermission: p['offboarding.case.read'],
    hiddenFromSubject: true,
    // Steps aside for the person's own resignation (closeSetAside).
    systemWithdrawable: true,
    onApproved,
    onRejected: settle('rejected'),
    onSentBack: settle('sent_back'),
    onWithdrawn: settle('withdrawn'),
  });
  defineApprovalEntity({
    entityType: SEPARATION_ENTITY,
    // Like the exit module's own reads: nothing of an exit HR raised until it is approved.
    hiddenFromSubject: true,
    subject: 'person',
    readPermission: p['offboarding.case.read'],
    // Steps aside for the person's own resignation (closeSetAside).
    systemWithdrawable: true,
    onApproved,
    onRejected: settle('rejected'),
    onSentBack: settle('sent_back'),
    onWithdrawn: settle('withdrawn'),
  });
}

/** A case by its approval request (the inbox knows only the record). */
export async function caseOfRequest(s: ScopedSession, entityId: string): Promise<string> {
  const [row] = await trustedSession(s)
    .tx.select({ id: exitCases.id })
    .from(exitCases)
    .where(and(eq(exitCases.orgId, s.actor.orgId), eq(exitCases.id, entityId)));
  if (!row) throw new NotFoundError();
  return row.id;
}
