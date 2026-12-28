import { z } from 'zod';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  absencePayChoices,
  payrollRunPeople,
  payrollRuns,
  people,
  ABSENCE_PAY_CHOICES,
  type AbsenceCaseRow,
  type AbsencePayChoiceRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  ConflictError,
  defineApprovalEntity,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  rejectRequest,
  ScopedSession,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  withdrawRequestAsSystem,
  type ApprovalOutcomeContext,
} from '@solarhr/core';
import { convertAbsenceToLossOfPay } from '@solarhr/module-leave';
import { monthWindow } from '@solarhr/module-settlements';
import { refuseOwnDecision } from '@solarhr/module-people';
import { ABSENCE_AUDIT, ABSENCE_PAY_ENTITY } from '../constants';
import { can, delegated, orgToday, require_, requireUser, trustedSession } from '../context';
import { offboardingPermissions as p } from '../permissions';
import { monthOf } from '../pure/absence';
import { addDays, monthEnd } from '../pure/dates';
import {
  absenceEvent,
  absenceResource,
  absenceRow,
  absentDays,
  actOn,
  isSentBack,
  requireKnownDays,
} from './shared';

/*
 * How a person who has stopped coming is paid while their case is open: HR asks, for a pay month, to
 * pay the days worked (every absent day is recorded as loss of pay, reversible if they return and
 * leave is granted) or to leave them out of the run (everything is paid later: by a supplementary run
 * on return or resignation, by the settlement on abandonment). It is a change of money, so a second
 * person approves it and only then does it take effect. The pay run is blocked until one is
 * approved, and it cannot be changed once a run of that month has paid them. A month a locked run
 * left them out of is paid by a later pay run for that month. Neither forfeits anything.
 */

export const payChoiceInput = z.object({
  caseId: z.uuid(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  choice: z.enum(ABSENCE_PAY_CHOICES),
  reason: z.string().trim().min(5).max(300),
});

/**
 * What the locked and paid runs of a month did with the person: `paid` when one holds a full row for
 * them, else `left_out` when one was locked without them. An off-cycle run dated in the month
 * decides nothing about the month's salary. With `lock`, the month's runs are held until the caller
 * commits: a run being locked at the same moment is seen as locked, or sees the choice.
 */
async function lockedRunsSay(
  s: ScopedSession,
  personId: string,
  month: string,
  options: { lock?: boolean } = {},
): Promise<'paid' | 'left_out' | null> {
  const q = trustedSession(s)
    .tx.select({
      status: payrollRuns.status,
      kind: payrollRuns.kind,
      state: payrollRunPeople.state,
      mode: payrollRunPeople.mode,
    })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.personId, personId),
        eq(payrollRuns.periodFrom, month),
      ),
    );
  const rows = options.lock ? await q.for('update', { of: payrollRuns }) : await q;
  const closed = rows.filter(
    (r) => (r.status === 'locked' || r.status === 'paid') && r.kind !== 'off_cycle',
  );
  if (closed.some((r) => r.mode === 'full' && r.state !== 'excluded')) return 'paid';
  return closed.some((r) => r.state === 'excluded') ? 'left_out' : null;
}

/** A month already paid takes no choice; one a run left them out of cannot be asked to be paid. */
function refuseSettledMonth(said: 'paid' | 'left_out' | null, choice: string): void {
  if (said === 'paid') throw new ConflictError('errors.offboarding.payMonthLocked');
  if (said === 'left_out' && choice === 'pay_worked')
    throw new ConflictError('errors.offboarding.monthLeftOut');
}

/**
 * The days a choice for a month is decided on: those of the attendance period its run reads, from
 * the start of the absence, as far as they have passed. A day of another month's period never
 * holds this one up.
 */
async function decidedDays(
  s: ScopedSession,
  row: AbsenceCaseRow,
  month: string,
  today: string,
): Promise<{ from: string; to: string }> {
  const window = await monthWindow(trustedSession(s), row, month);
  const yesterday = addDays(today, -1);
  return {
    from: row.absentFrom > window.from ? row.absentFrom : window.from,
    to: window.to < yesterday ? window.to : yesterday,
  };
}

export async function chooseAbsencePay(
  s: ScopedSession,
  raw: z.input<typeof payChoiceInput>,
): Promise<{ id: string }> {
  const input = payChoiceInput.parse(raw);
  const userId = requireUser(s);
  const row = await actOn(s, input.caseId, p['offboarding.absence.decide']);
  if (row.stage !== 'open' && row.stage !== 'deciding')
    throw new ConflictError('errors.offboarding.absenceNotOpen');
  const month = `${input.month}-01`;
  const today = await orgToday(s.tx, s.actor.orgId);
  if (month > monthOf(today) || monthEnd(month) < row.absentFrom)
    throw new ValidationError('errors.offboarding.badPayMonth');
  // A month with no day worked has nothing to pay: the person is left out of it.
  if (input.choice === 'pay_worked') {
    if (row.lastAttendedOn < month) throw new ValidationError('errors.offboarding.noDayWorked');
    // It records loss of pay, which needs the right to record it, here as anywhere.
    if (!can(s, 'leave.lop.manage')) throw new AccessDeniedError();
  }
  refuseSettledMonth(await lockedRunsSay(s, row.personId, month), input.choice);
  const asked = await decidedDays(s, row, month, today);
  await requireKnownDays(s, row.personId, asked.from, asked.to);
  const [waiting] = await trustedSession(s)
    .tx.select({ id: absencePayChoices.id })
    .from(absencePayChoices)
    .where(
      and(
        eq(absencePayChoices.caseId, row.id),
        eq(absencePayChoices.month, month),
        eq(absencePayChoices.status, 'pending'),
      ),
    );
  if (waiting) throw new ConflictError('errors.offboarding.payChoiceWaiting');
  const [choice] = await trustedSession(s)
    .tx.insert(absencePayChoices)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      month,
      choice: input.choice,
      reason: input.reason,
      chosenBy: userId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
    })
    .returning();
  const [person] = await trustedSession(s)
    .tx.select({ name: people.fullName })
    .from(people)
    .where(eq(people.id, row.personId));
  const request = await s.tx.transaction((inner) =>
    submitForApproval(new ScopedSession(inner, s.actor, getFieldCipher()), {
      entityType: ABSENCE_PAY_ENTITY,
      entityId: choice!.id,
      makerId: userId,
      title: `Pay during absence: ${person?.name ?? ''}`.slice(0, 200),
      facts: {
        subjectId: row.personId,
        legalEntityId: row.legalEntityId,
        departmentId: row.departmentId,
      },
    }),
  );
  await trustedSession(s)
    .tx.update(absencePayChoices)
    .set({ approvalRequestId: request.id })
    .where(eq(absencePayChoices.id, choice!.id));
  await absenceEvent(s, row, `pay_${input.choice}_asked`, {
    comment: `${input.month}: ${input.reason}`,
  });
  await s.audit({
    action: 'offboarding.absence.pay_asked',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { month: input.month, choice: input.choice },
    metadata: { reason: input.reason },
  });
  return { id: choice!.id };
}

async function choiceRow(
  s: ScopedSession,
  id: string,
  options: { lock?: boolean } = {},
): Promise<AbsencePayChoiceRow> {
  const q = trustedSession(s)
    .tx.select()
    .from(absencePayChoices)
    .where(and(eq(absencePayChoices.orgId, s.actor.orgId), eq(absencePayChoices.id, id)));
  const [row] = options.lock ? await q.for('update') : await q;
  if (!row) throw new NotFoundError();
  return row;
}

export const decidePayInput = z.object({
  choiceId: z.uuid(),
  action: z.enum(['approve', 'reject']),
  comment: z.string().trim().max(1000).nullish(),
});

/** The second person decides on the case's screen (the approvals screen does the same). */
export async function decideAbsencePay(
  s: ScopedSession,
  raw: z.input<typeof decidePayInput>,
): Promise<void> {
  const input = decidePayInput.parse(raw);
  requireUser(s);
  require_(s, p['offboarding.absence.approve']);
  const choice = await choiceRow(s, input.choiceId);
  if (choice.status !== 'pending' || !choice.approvalRequestId)
    throw new ConflictError('errors.offboarding.notPending');
  const comment = input.comment?.trim() || null;
  // The engine refuses anyone not assigned, and whoever asked.
  if (input.action === 'approve') await approveRequest(s, choice.approvalRequestId, { comment });
  else await rejectRequest(s, choice.approvalRequestId, { comment });
}

/**
 * Whoever asked takes it back; once sent back, anyone who manages the case may, to ask again.
 */
export async function withdrawAbsencePay(
  s: ScopedSession,
  input: { choiceId: string },
): Promise<void> {
  const userId = requireUser(s);
  require_(s, p['offboarding.absence.decide']);
  const choice = await choiceRow(s, input.choiceId);
  // In scope of the case, and never on a case about themself.
  const row = await actOn(s, choice.caseId, p['offboarding.absence.decide']);
  if (choice.status !== 'pending' || !choice.approvalRequestId)
    throw new ConflictError('errors.offboarding.notPending');
  if (choice.chosenBy === userId) {
    await withdrawRequest(s, choice.approvalRequestId);
    return;
  }
  if (!(await isSentBack(s, choice.approvalRequestId)))
    throw new ConflictError('errors.offboarding.notYourRequest');
  await withdrawRequestAsSystem(trustedSession(s), choice.approvalRequestId, {
    comment: 'Taken back by HR after it was sent back.',
    causedBy: { entityType: ABSENCE_AUDIT, entityId: row.id },
    closedBy: 'hr',
  });
}

/** A case closed: nothing about it is left waiting. */
export async function withdrawPayChoices(s: ScopedSession, row: AbsenceCaseRow): Promise<void> {
  const waiting = await trustedSession(s)
    .tx.select()
    .from(absencePayChoices)
    .where(and(eq(absencePayChoices.caseId, row.id), eq(absencePayChoices.status, 'pending')));
  for (const choice of waiting)
    if (choice.approvalRequestId)
      await withdrawRequestAsSystem(trustedSession(s), choice.approvalRequestId, {
        comment: 'Closed with the absence case.',
        causedBy: { entityType: ABSENCE_AUDIT, entityId: row.id },
      });
}

async function approved(context: ApprovalOutcomeContext): Promise<void> {
  const { session, trusted, request } = context;
  const choice = await choiceRow(trusted, request.entityId, { lock: true });
  await refuseOwnDecision(context, choice.personId, 'errors.offboarding.ownDecision');
  if (!hasPermission(session.actor, p['offboarding.absence.approve']))
    throw new AccessDeniedError('errors.offboarding.notApprover');
  if (choice.status !== 'pending') throw new ConflictError('errors.offboarding.notPending');
  const row = await absenceRow(trusted, choice.caseId, { lock: true });
  if (row.stage !== 'open' && row.stage !== 'deciding')
    throw new ConflictError('errors.offboarding.absenceNotOpen');
  refuseSettledMonth(
    await lockedRunsSay(trusted, row.personId, choice.month, { lock: true }),
    choice.choice,
  );
  const today = await orgToday(session.tx, session.actor.orgId);
  const window = await decidedDays(trusted, row, choice.month, today);
  await requireKnownDays(trusted, row.personId, window.from, window.to);
  await trusted.tx
    .update(absencePayChoices)
    .set({ status: 'superseded' })
    .where(
      and(
        eq(absencePayChoices.caseId, row.id),
        eq(absencePayChoices.month, choice.month),
        eq(absencePayChoices.status, 'approved'),
      ),
    );
  await trusted.tx
    .update(absencePayChoices)
    .set({ status: 'approved', decidedBy: session.actor.userId, decidedAt: new Date() })
    .where(eq(absencePayChoices.id, choice.id));

  let recorded = 0;
  if (choice.choice === 'pay_worked') {
    // Asked by someone who may record loss of pay and agreed by a second person.
    const recorder = delegated(session, ['leave.lop.manage']);
    for (const day of await absentDays(session, row.personId, window.from, window.to)) {
      if (day.state !== 'undecided') continue;
      await convertAbsenceToLossOfPay(recorder, {
        personId: row.personId,
        date: day.date,
        reason: 'Absent without notice: loss of pay, reversed if leave is granted.',
      });
      recorded += 1;
    }
  }
  const month = choice.month.slice(0, 7);
  await absenceEvent(session, row, `pay_${choice.choice}`, {
    comment: `${month}: ${choice.reason}`,
  });
  await session.audit({
    action: 'offboarding.absence.pay_chosen',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { month, choice: choice.choice, lossOfPayDays: recorded },
  });
}

const ended =
  (status: 'rejected' | 'withdrawn') =>
  async (context: ApprovalOutcomeContext): Promise<void> => {
    const { session, trusted, request } = context;
    const choice = await choiceRow(trusted, request.entityId, { lock: true });
    if (choice.status !== 'pending') return;
    await trusted.tx
      .update(absencePayChoices)
      .set({ status, decidedBy: session.actor.userId, decidedAt: new Date() })
      .where(eq(absencePayChoices.id, choice.id));
    await session.audit({
      action: `offboarding.absence.pay_${status}`,
      entityType: ABSENCE_AUDIT,
      entityId: choice.caseId,
      after: { month: choice.month.slice(0, 7), choice: choice.choice },
    });
  };

let registered = false;
export function registerAbsencePayApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: ABSENCE_PAY_ENTITY,
    subject: 'person',
    readPermission: p['offboarding.absence.read'],
    hiddenFromSubject: true,
    systemWithdrawable: true,
    onApproved: approved,
    onRejected: ended('rejected'),
    // Sent back it stays waiting until whoever asked takes it back and asks again: what was asked
    // is never rewritten.
    onSentBack: async () => {},
    onWithdrawn: ended('withdrawn'),
  });
}

/** Every choice of a case, oldest first. */
export async function payChoicesOf(s: ScopedSession, caseId: string) {
  return trustedSession(s)
    .tx.select()
    .from(absencePayChoices)
    .where(and(eq(absencePayChoices.orgId, s.actor.orgId), eq(absencePayChoices.caseId, caseId)))
    .orderBy(asc(absencePayChoices.createdAt));
}

/** The case a pay choice belongs to (the approvals inbox knows only the choice). */
export async function caseOfPayChoice(s: ScopedSession, choiceId: string): Promise<string> {
  const userId = requireUser(s);
  require_(s, p['offboarding.absence.read']);
  const choice = await choiceRow(s, choiceId);
  if (choice.chosenBy === userId) return choice.caseId;
  const row = await absenceRow(s, choice.caseId);
  const ok = await s.allows(absenceResource, p['offboarding.absence.read'], {
    orgId: s.actor.orgId,
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    personId: row.personId,
  });
  if (!ok) throw new NotFoundError();
  return choice.caseId;
}
