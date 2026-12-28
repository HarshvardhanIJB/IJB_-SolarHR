import { and, asc, desc, eq, inArray, ne, isNull } from '@solarhr/db/orm';
import {
  joinings,
  joiningAcknowledgements,
  joiningConversions,
  joiningEvents as joiningEventRows,
  joiningTasks,
  onboardingCases,
  probationPeriods,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  DomainError,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  ScopedSession,
  ValidationError,
} from '@solarhr/core';
import { isWeeklyOff, loadDirectory } from '@solarhr/module-attendance';
import { holidaysAt } from '@solarhr/module-leave';
import { cancelCase, listCases, reopenCase, type CaseSummary } from '@solarhr/module-onboarding';
import { offerTermsFor, recordDidNotJoin, undoDidNotJoin } from '@solarhr/module-offers';
import { getPositionAsOf } from '@solarhr/module-org';
import {
  addEvent,
  auditJoining,
  delegated,
  joiningsResource,
  orgToday,
  probationPeriodsResource,
  requireStaff,
  sessionToday,
  staffJoining,
  trustedSession,
  type JoiningRow,
} from './context';
import { addDays, daysBetween, isTaskOverdue, withinUndoWindow } from './logic';
import { colleaguesWithLogin, managerForSeat } from './lookup';
import { joiningEvents, notifyQuietly, STAFF_LINKS } from './notify';
import { joiningPermissions as p } from './permissions';
import { ensureAcknowledgements } from './policies';
import { createTasks, moveTaskDates } from './tasks';

/*
 * The joining record (ONB-08): one per accepted offer that has an onboarding case. It is made when
 * the case exists (a hook after acceptance, or on first read, so a missing one can never block
 * anyone) and holds the planned joining date, the buddy and the status: preparing, joined or did
 * not join. Postponing and "did not join" live here too.
 */

export type { JoiningRow };
export const REASON = { min: 5, max: 300 } as const;

function cleanReason(reason: string | undefined | null): string {
  const text = (reason ?? '').trim();
  if (text.length < REASON.min || text.length > REASON.max)
    throw new ValidationError('errors.joining.reasonRequired');
  return text;
}

// ---------------------------------------------------------------------------------- opening

export interface OpenResult {
  joiningId: string;
  created: boolean;
}

/**
 * Makes the joining of an application that has an onboarding case: copies what the case knows (the
 * seat, the facts, the date), then adds the tasks and the before-joining policies that apply. Safe to
 * call twice: an application has one joining. Runs as the system after the caller's own checks.
 */
export async function openJoining(s: ScopedSession, applicationId: string): Promise<OpenResult> {
  const t = trustedSession(s);
  const orgId = s.actor.orgId;
  const [existing] = await t.tx
    .select({ id: joinings.id })
    .from(joinings)
    .where(and(eq(joinings.orgId, orgId), eq(joinings.applicationId, applicationId)));
  if (existing) return { joiningId: existing.id, created: false };
  // The case is another module's record: read once, here, to copy what a joining must know.
  const [kase] = await t.tx
    .select()
    .from(onboardingCases)
    .where(and(eq(onboardingCases.orgId, orgId), eq(onboardingCases.applicationId, applicationId)));
  if (!kase || kase.status === 'cancelled') throw new NotFoundError();
  const today = await orgToday(t.tx, orgId);
  // The agreed terms of the offer: only the probation period is kept here, for the record and the conversion.
  const terms = await offerTermsFor(t, applicationId);
  const [row] = await t.tx
    .insert(joinings)
    .values({
      orgId,
      applicationId,
      caseId: kase.id,
      offerId: kase.offerId,
      personId: kase.personId,
      candidateUserId: kase.candidateUserId,
      positionId: kase.positionId,
      gradeId: kase.gradeId,
      departmentId: kase.departmentId,
      legalEntityId: kase.legalEntityId,
      locationId: kase.locationId,
      facts: {
        ...(kase.facts as Record<string, unknown>),
        probationMonths: terms.probationMonths,
      },
      joiningDate: kase.joiningDate,
      originalJoiningDate: kase.joiningDate,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await createTasks(t, row!, today);
  await ensureAcknowledgements(t, row!, 'before_joining', { today });
  await addEvent(t, { joiningId: row!.id, kind: 'opened' });
  await auditJoining(t, row!.id, 'joining.open', { applicationId, joiningDate: kase.joiningDate });
  return { joiningId: row!.id, created: true };
}

/** Opens the joining of every live case that has none. A failure on one never stops the others. */
export async function ensureJoinings(s: ScopedSession): Promise<number> {
  const t = trustedSession(s);
  const orgId = s.actor.orgId;
  const missing = await t.tx
    .select({ applicationId: onboardingCases.applicationId })
    .from(onboardingCases)
    .leftJoin(joinings, eq(joinings.caseId, onboardingCases.id))
    .where(
      and(
        eq(onboardingCases.orgId, orgId),
        ne(onboardingCases.status, 'cancelled'),
        isNull(joinings.id),
      ),
    );
  let made = 0;
  for (const { applicationId } of missing) {
    try {
      await t.tx.transaction((inner) =>
        openJoining(new ScopedSession(inner, t.actor, getFieldCipher()), applicationId),
      );
      made += 1;
    } catch (error) {
      if (!(error instanceof DomainError))
        console.warn(`[joining] could not open a joining: ${(error as Error).name}`);
    }
  }
  return made;
}

// ------------------------------------------------------------------------------------ the list

export type OwnerCounts = {
  hr: number;
  reporting_manager: number;
  role: number;
  buddy: number;
  joiner: number;
};

export interface JoinerSummary {
  id: string;
  applicationId: string;
  personId: string;
  name: string;
  positionTitle: string;
  departmentName: string;
  locationName: string | null;
  /** The seat and its ids, for a reader that filters by them or follows its reporting line. */
  positionId: string;
  departmentId: string;
  gradeId: string;
  legalEntityId: string | null;
  locationId: string | null;
  joiningDate: string;
  daysToJoining: number;
  status: 'preparing' | 'joined' | 'did_not_join';
  postponedTimes: number;
  onboarding: CaseSummary['status'] | null;
  onboardingWaitingOn: CaseSummary['waitingOn'] | null;
  tasksOpen: number;
  tasksTotal: number;
  tasksOverdue: number;
  /** Open tasks by who owns them: where the work is waiting. */
  openByOwner: OwnerCounts;
  policiesUnsigned: number;
  conversion: 'none' | 'pending' | 'converted';
}

export interface JoinerFilter {
  status?: ('preparing' | 'joined' | 'did_not_join')[] | undefined;
  search?: string | undefined;
  overdueOnly?: boolean | undefined;
}

/** The joiners of the people in scope, soonest first: who joins when, what is outstanding and on whom. */
export async function listJoiners(
  s: ScopedSession,
  filter: JoinerFilter = {},
): Promise<{ today: string; joiners: JoinerSummary[] }> {
  requireStaff(s);
  if (!hasPermission(s.actor, p['joining.record.read'])) throw new AccessDeniedError();
  await ensureJoinings(s);
  const scope = await s.where(joiningsResource, p['joining.record.read']);
  const today = await sessionToday(s);
  const rows = await s.tx
    .select()
    .from(joinings)
    .where(and(scope, filter.status?.length ? inArray(joinings.status, filter.status) : undefined))
    .orderBy(asc(joinings.joiningDate), desc(joinings.createdAt))
    .limit(500);
  if (rows.length === 0) return { today, joiners: [] };
  const ids = rows.map((r) => r.id);
  const tasks = await s.tx.select().from(joiningTasks).where(inArray(joiningTasks.joiningId, ids));
  const acks = await s.tx
    .select()
    .from(joiningAcknowledgements)
    .where(inArray(joiningAcknowledgements.joiningId, ids));
  const conversions = await s.tx
    .select({ joiningId: joiningConversions.joiningId, status: joiningConversions.status })
    .from(joiningConversions)
    .where(inArray(joiningConversions.joiningId, ids));
  const cases = (await listCases(delegated(s, ['onboarding.case.read']))).cases;
  const caseOf = new Map(cases.map((c) => [c.applicationId, c]));
  let out = rows.map((row): JoinerSummary => {
    const mine = tasks.filter((t) => t.joiningId === row.id && t.status !== 'cancelled');
    const open = mine.filter((t) => t.status === 'open');
    const facts = row.facts as {
      candidateName?: string;
      positionTitle?: string;
      departmentName?: string;
      locationName?: string | null;
    };
    const kase = caseOf.get(row.applicationId);
    const conversion = conversions.find((c) => c.joiningId === row.id && c.status === 'converted')
      ? 'converted'
      : conversions.find((c) => c.joiningId === row.id && c.status === 'pending')
        ? 'pending'
        : 'none';
    return {
      id: row.id,
      applicationId: row.applicationId,
      personId: row.personId,
      name: facts.candidateName ?? '',
      positionTitle: facts.positionTitle ?? '',
      departmentName: facts.departmentName ?? '',
      locationName: facts.locationName ?? null,
      positionId: row.positionId,
      departmentId: row.departmentId,
      gradeId: row.gradeId,
      legalEntityId: row.legalEntityId,
      locationId: row.locationId,
      joiningDate: row.joiningDate,
      daysToJoining: daysBetween(today, row.joiningDate),
      status: row.status as JoinerSummary['status'],
      postponedTimes: row.postponedTimes,
      onboarding: kase?.status ?? null,
      onboardingWaitingOn: kase?.waitingOn ?? null,
      tasksOpen: open.length,
      tasksTotal: mine.length,
      tasksOverdue: open.filter((t) => isTaskOverdue({ status: 'open', dueDate: t.dueDate }, today))
        .length,
      openByOwner: {
        hr: open.filter((t) => t.ownerKind === 'hr').length,
        reporting_manager: open.filter((t) => t.ownerKind === 'reporting_manager').length,
        role: open.filter((t) => t.ownerKind === 'role').length,
        buddy: open.filter((t) => t.ownerKind === 'buddy').length,
        joiner: open.filter((t) => t.ownerKind === 'joiner').length,
      },
      policiesUnsigned: acks.filter((a) => a.joiningId === row.id && a.status !== 'signed').length,
      conversion,
    };
  });
  if (filter.overdueOnly) out = out.filter((j) => j.tasksOverdue > 0);
  const q = filter.search?.trim().toLowerCase();
  if (q)
    out = out.filter((j) =>
      `${j.name} ${j.positionTitle} ${j.departmentName}`.toLowerCase().includes(q),
    );
  return { today, joiners: out };
}

// -------------------------------------------------------------------------------- postponing

export interface PostponeInput {
  newDate: string;
  reason: string;
}

/**
 * Moves the planned joining date. The due dates of the open tasks and of the unsigned policies move
 * with it; the owners of those tasks and the joiner are told. The reason is kept in the history.
 */
export async function postponeJoining(
  s: ScopedSession,
  joiningId: string,
  input: PostponeInput,
): Promise<{ joiningDate: string }> {
  const row = await staffJoining(s, joiningId, p['joining.record.manage'], { lock: true });
  const reason = cleanReason(input.reason);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.newDate))
    throw new ValidationError('errors.joining.badDate');
  if (row.status !== 'preparing') throw new ConflictError('errors.joining.notPreparing');
  const today = await sessionToday(s);
  if (input.newDate < today) throw new ValidationError('errors.joining.dateInPast');
  if (input.newDate === row.joiningDate) throw new ValidationError('errors.joining.sameDate');
  const [pending] = await s.tx
    .select({ id: joiningConversions.id })
    .from(joiningConversions)
    .where(and(eq(joiningConversions.joiningId, row.id), eq(joiningConversions.status, 'pending')));
  if (pending) throw new ConflictError('errors.joining.conversionPending');
  const t = trustedSession(s);
  await s.tx
    .update(joinings)
    .set({
      joiningDate: input.newDate,
      postponedTimes: row.postponedTimes + 1,
      updatedBy: s.actor.userId,
    })
    .where(eq(joinings.id, row.id));
  const moved = await moveTaskDates(s, row.id, input.newDate);
  // Policies due "before joining" are due on the new date; those after joining are not asked yet.
  const unsigned = await s.tx
    .select()
    .from(joiningAcknowledgements)
    .where(
      and(
        eq(joiningAcknowledgements.joiningId, row.id),
        ne(joiningAcknowledgements.status, 'signed'),
      ),
    );
  for (const ack of unsigned) {
    if (ack.dueDate === row.joiningDate)
      await t.tx
        .update(joiningAcknowledgements)
        .set({ dueDate: input.newDate })
        .where(eq(joiningAcknowledgements.id, ack.id));
  }
  await addEvent(s, {
    joiningId: row.id,
    kind: 'postponed',
    reason,
    detail: { from: row.joiningDate, to: input.newDate, tasksMoved: moved.length },
  });
  await auditJoining(
    s,
    row.id,
    'joining.postpone',
    { tasksMoved: moved.length, reasonGiven: true },
    { joiningDate: row.joiningDate },
    { joiningDate: input.newDate },
  );
  const facts = row.facts as { candidateName?: string };
  const owners = new Set<string | null>(moved.map((task) => task.assigneeUserId));
  owners.add(row.candidateUserId);
  await notifyQuietly(
    t,
    joiningEvents.postponed,
    [...owners],
    { joinerName: facts.candidateName ?? '', joiningDate: input.newDate },
    STAFF_LINKS.myTasks,
  );
  return { joiningDate: input.newDate };
}

// ------------------------------------------------------------------------------ did not join

/**
 * The person will not join. The open tasks are cancelled, the onboarding case is cancelled through
 * onboarding's own export, the accepted offer is closed as "did not join", and the seat stays
 * vacant: nothing was started in it. The reason is kept in the history. Refused while a conversion,
 * or a withdrawal of the offer, waits for its decision.
 */
export async function markDidNotJoin(
  s: ScopedSession,
  joiningId: string,
  input: { reason: string },
): Promise<void> {
  const row = await staffJoining(s, joiningId, p['joining.record.manage'], { lock: true });
  const reason = cleanReason(input.reason);
  if (row.status !== 'preparing') throw new ConflictError('errors.joining.notPreparing');
  const [pending] = await s.tx
    .select({ id: joiningConversions.id })
    .from(joiningConversions)
    .where(and(eq(joiningConversions.joiningId, row.id), eq(joiningConversions.status, 'pending')));
  if (pending) throw new ConflictError('errors.joining.conversionPending');
  await s.tx
    .update(joinings)
    .set({ status: 'did_not_join', didNotJoinReason: reason, updatedBy: s.actor.userId })
    .where(eq(joinings.id, row.id));
  const cancelled = await s.tx
    .update(joiningTasks)
    .set({ status: 'cancelled', updatedBy: s.actor.userId })
    .where(and(eq(joiningTasks.joiningId, row.id), eq(joiningTasks.status, 'open')))
    .returning({ id: joiningTasks.id, assignee: joiningTasks.assigneeUserId });
  const caseCancelled = await cancelCase(
    delegated(s, ['onboarding.case.manage']),
    row.caseId,
    reason,
  );
  await recordDidNotJoin(delegated(s, ['offers.offer.manage']), row.applicationId, { reason });
  // The day, and what was closed here and not before, are what an undo goes by.
  await addEvent(s, {
    joiningId: row.id,
    kind: 'did_not_join',
    reason,
    detail: { on: await sessionToday(s), tasks: cancelled.map((c) => c.id), caseCancelled },
  });
  await auditJoining(
    s,
    row.id,
    'joining.did_not_join',
    { tasksCancelled: cancelled.length, reasonGiven: true },
    { status: row.status },
    { status: 'did_not_join' },
  );
  const facts = row.facts as { candidateName?: string };
  await notifyQuietly(
    trustedSession(s),
    joiningEvents.didNotJoin,
    cancelled.map((c) => c.assignee),
    { joinerName: facts.candidateName ?? '' },
    STAFF_LINKS.joiners,
  );
}

/**
 * The company's days off at the joining's place: the default roster's week and the published
 * holidays.
 */
async function daysOff(
  t: ScopedSession,
  row: JoiningRow,
  from: string,
): Promise<(date: string) => boolean> {
  const to = addDays(from, 40);
  const place = {
    legalEntityId: row.legalEntityId,
    locationId: row.locationId,
    stateCode: (row.facts as { stateCode?: string | null }).stateCode ?? null,
  };
  const directory = await loadDirectory(t, [], from, to);
  const seat = {
    ...place,
    positionId: row.positionId,
    departmentId: row.departmentId,
    reportsToPositionId: null,
    gradeId: '',
    gradeCode: null,
    locationCode: null,
  };
  const holidays = new Set(
    (await holidaysAt(t, { from, to, ...place })).map((holiday) => holiday.date),
  );
  return (date) => {
    const off = directory.rosterOf(row.personId, seat, date).offDays;
    return holidays.has(date) || (off !== null && isWeeklyOff(date, off));
  };
}

/**
 * Puts a joining marked "did not join" by mistake back to preparing. A second person does it, with
 * a reason, on that day or the next working day, and only while the seat is still free. What the
 * mark closed is reopened (a case HR had already cancelled stays cancelled); both names are on the
 * record. Appointment letters it cancelled are issued again by hand.
 */
export async function undoMarkDidNotJoin(
  s: ScopedSession,
  joiningId: string,
  input: { reason: string },
): Promise<{ reopened: string[] }> {
  const row = await staffJoining(s, joiningId, p['joining.record.manage'], { lock: true });
  const reason = cleanReason(input.reason);
  if (row.status !== 'did_not_join') throw new ConflictError('errors.joining.notDidNotJoin');
  const [mark] = await s.tx
    .select()
    .from(joiningEventRows)
    .where(and(eq(joiningEventRows.joiningId, row.id), eq(joiningEventRows.kind, 'did_not_join')))
    .orderBy(desc(joiningEventRows.createdAt))
    .limit(1);
  if (!mark) throw new NotFoundError();
  if (mark.actorId === s.actor.userId) throw new ConflictError('errors.joining.sameUser');
  const detail = (mark.detail ?? {}) as {
    on?: string;
    tasks?: string[];
    caseCancelled?: boolean;
  };
  const today = await sessionToday(s);
  const t = trustedSession(s);
  if (!detail.on || !withinUndoWindow(detail.on, today, await daysOff(t, row, detail.on)))
    throw new ConflictError('errors.joining.undoTooLate');

  const seat = await getPositionAsOf(
    t,
    row.positionId,
    row.joiningDate > today ? row.joiningDate : today,
  ).catch((error: unknown) => {
    // Only "there is no such seat now" reads as taken; anything else is a fault to see.
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  const [other] = await t.tx
    .select({ id: joinings.id })
    .from(joinings)
    .where(
      and(
        eq(joinings.orgId, s.actor.orgId),
        eq(joinings.positionId, row.positionId),
        ne(joinings.id, row.id),
        inArray(joinings.status, ['preparing', 'joined']),
      ),
    )
    .limit(1);
  if (!seat || seat.filled || other) throw new ConflictError('errors.joining.seatTaken');

  await s.tx
    .update(joinings)
    .set({ status: 'preparing', didNotJoinReason: null, updatedBy: s.actor.userId })
    .where(eq(joinings.id, row.id));
  const tasks =
    detail.tasks && detail.tasks.length > 0
      ? await s.tx
          .update(joiningTasks)
          .set({ status: 'open', updatedBy: s.actor.userId })
          .where(
            and(
              eq(joiningTasks.joiningId, row.id),
              eq(joiningTasks.status, 'cancelled'),
              inArray(joiningTasks.id, detail.tasks),
            ),
          )
          .returning({ id: joiningTasks.id })
      : [];
  if (detail.caseCancelled)
    await reopenCase(delegated(s, ['onboarding.case.manage']), row.caseId, reason);
  // The offer adds itself to this list on its own history, when there was one to reopen.
  const reopened = [
    'the joining',
    `${tasks.length} task${tasks.length === 1 ? '' : 's'}`,
    ...(detail.caseCancelled ? ['the onboarding case'] : []),
  ];
  await undoDidNotJoin(delegated(s, ['offers.offer.manage']), row.applicationId, {
    reason,
    reopened,
  });
  await addEvent(s, {
    joiningId: row.id,
    kind: 'did_not_join_undone',
    reason,
    detail: { reopened, markedBy: mark.actorId },
  });
  await auditJoining(
    s,
    row.id,
    'joining.did_not_join_undo',
    { tasksReopened: tasks.length, markedBy: mark.actorId, undoneBy: s.actor.userId },
    { status: 'did_not_join' },
    { status: 'preparing' },
  );
  return { reopened };
}

// ---------------------------------------------------------------------------------- the buddy

/** Colleagues of the joiner's department who can be a buddy: they hold a seat and have a login. */
export async function listBuddyOptions(
  s: ScopedSession,
  joiningId: string,
): Promise<{ personId: string; name: string; positionTitle: string | null }[]> {
  const row = await buddyAccess(s, joiningId);
  const t = trustedSession(s);
  const today = await sessionToday(s);
  const manager = await managerForSeat(
    t,
    row.positionId,
    row.joiningDate > today ? row.joiningDate : today,
  ).catch(() => null);
  const people = await colleaguesWithLogin(
    t,
    row.departmentId,
    today,
    [row.personId],
    manager?.positionId ?? null,
  );
  return people.map((c) => ({
    personId: c.personId,
    name: c.name,
    positionTitle: c.positionTitle,
  }));
}

/** HR, or the joiner's reporting manager, may choose the buddy. */
async function buddyAccess(s: ScopedSession, joiningId: string): Promise<JoiningRow> {
  const userId = requireStaff(s);
  const t = trustedSession(s);
  const [row] = await t.tx
    .select()
    .from(joinings)
    .where(and(eq(joinings.orgId, s.actor.orgId), eq(joinings.id, joiningId)))
    .for('update');
  if (!row) throw new NotFoundError();
  if (hasPermission(s.actor, p['joining.record.manage'])) {
    const scope = await s.where(joiningsResource, p['joining.record.manage']);
    const [visible] = await s.tx
      .select({ id: joinings.id })
      .from(joinings)
      .where(and(scope, eq(joinings.id, joiningId)));
    if (visible) return row;
  }
  const today = await sessionToday(s);
  const manager = await managerForSeat(
    t,
    row.positionId,
    row.joiningDate > today ? row.joiningDate : today,
  ).catch(() => null);
  if (manager?.userId === userId) return row;
  throw new NotFoundError();
}

/**
 * Chooses the buddy: a colleague with a login. The tasks owned by "the buddy" go to them, and they
 * are told. Choosing again replaces the earlier buddy on the tasks that are still open.
 */
export async function assignBuddy(
  s: ScopedSession,
  joiningId: string,
  input: { personId: string },
): Promise<void> {
  const row = await buddyAccess(s, joiningId);
  if (row.status !== 'preparing' && row.status !== 'joined')
    throw new ConflictError('errors.joining.notPreparing');
  const t = trustedSession(s);
  const today = await sessionToday(s);
  if (input.personId === row.personId) throw new ValidationError('errors.joining.unknownPerson');
  const manager = await managerForSeat(
    t,
    row.positionId,
    row.joiningDate > today ? row.joiningDate : today,
  ).catch(() => null);
  const options = await colleaguesWithLogin(
    t,
    row.departmentId,
    today,
    [row.personId],
    manager?.positionId ?? null,
  );
  const buddy = options.find((c) => c.personId === input.personId);
  if (!buddy?.userId) throw new ValidationError('errors.joining.unknownPerson');
  await t.tx
    .update(joinings)
    .set({ buddyPersonId: buddy.personId, buddyUserId: buddy.userId, updatedBy: s.actor.userId })
    .where(eq(joinings.id, row.id));
  const open = await t.tx
    .update(joiningTasks)
    .set({ assigneeUserId: buddy.userId, updatedBy: s.actor.userId })
    .where(
      and(
        eq(joiningTasks.joiningId, row.id),
        eq(joiningTasks.ownerKind, 'buddy'),
        eq(joiningTasks.status, 'open'),
      ),
    )
    .returning({ id: joiningTasks.id });
  await addEvent(s, {
    joiningId: row.id,
    kind: 'buddy_assigned',
    detail: { tasks: open.length, buddy: buddy.name },
  });
  await auditJoining(s, row.id, 'joining.buddy', {
    buddyPersonId: buddy.personId,
    tasks: open.length,
  });
  await notifyQuietly(
    t,
    joiningEvents.buddyAssigned,
    [buddy.userId],
    {
      joinerName: (row.facts as { candidateName?: string }).candidateName ?? '',
      joiningDate: row.joiningDate,
    },
    STAFF_LINKS.myTasks,
  );
}

// ------------------------------------------------------------------------------------- links

export interface JoiningLinks {
  joiningId: string | null;
  /** The employment whose probation the viewer may read, if any. */
  probationEmploymentId: string | null;
}

/**
 * Where a person's joining record and probation are, for the links on the onboarding case and on the
 * employee record. A part the viewer may not read is null: nothing is revealed about it.
 */
export async function joiningLinksFor(s: ScopedSession, personId: string): Promise<JoiningLinks> {
  requireStaff(s);
  let joiningId: string | null = null;
  if (hasPermission(s.actor, p['joining.record.read'])) {
    const scope = await s.where(joiningsResource, p['joining.record.read']);
    const [row] = await s.tx
      .select({ id: joinings.id })
      .from(joinings)
      .where(and(scope, eq(joinings.personId, personId)));
    joiningId = row?.id ?? null;
  }
  let probationEmploymentId: string | null = null;
  if (hasPermission(s.actor, p['joining.probation.read'])) {
    const scope = await s.where(probationPeriodsResource, p['joining.probation.read']);
    const [row] = await s.tx
      .select({ employmentId: probationPeriods.employmentId })
      .from(probationPeriods)
      .where(and(scope, eq(probationPeriods.personId, personId)))
      .limit(1);
    probationEmploymentId = row?.employmentId ?? null;
  }
  return { joiningId, probationEmploymentId };
}
