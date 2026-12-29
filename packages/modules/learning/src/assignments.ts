import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte } from '@solarhr/db/orm';
import {
  departments,
  learningAssessments,
  learningAssignments,
  learningAttempts,
  learningCourseItems,
  learningNominations,
  learningRules,
  learningSessions,
  learningTrainings,
  type COMPLETION_KINDS,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  businessDate,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, PATHS } from './constants';
import {
  audit,
  lineOfActor,
  orgTimezone,
  orgToday,
  ownPersonOrNull,
  peopleInScope,
  requireInScope,
  requireOrgWide,
  requireOwnOrInScope,
  requirePermission,
  seatedPeople,
  send,
} from './context';
import { findTraining, readSettings, type TrainingCategory } from './catalogue';
import { learningEvents } from './events';
import { learningPermissions as p } from './permissions';
import { addMonths, assignmentState, creditMonths, type AssignmentState } from './pure';

export type CompletionKind = (typeof COMPLETION_KINDS)[number];

export interface AssignmentView {
  id: string;
  personId: string;
  trainingId: string;
  trainingName: string;
  category: TrainingCategory;
  cycle: number;
  assignedOn: string;
  dueOn: string;
  completedOn: string | null;
  state: AssignmentState;
  source: 'rule' | 'manual';
  /** The training has content or questions to do on screen. */
  onScreen: boolean;
  assessed: boolean;
  /** A session they attended before this was assigned: it has not counted. */
  uncounted: Uncounted | null;
}

export interface Uncounted {
  sessionId: string;
  heldOn: string;
}

export async function dueSoonDays(s: ScopedSession): Promise<number> {
  return (await readSettings(s))?.dueSoonDays ?? 0;
}

/**
 * Attendance that counted for nothing, by open assignment: the person came to a session held before
 * the assignment was made. Not for a training with an assessment (the pass completes it), nor a
 * session that already counted or came before the last time the training was completed, nor one
 * older than the training's repeat interval (a setting where no rule repeats it): counted, it would
 * be due again at once.
 */
export async function uncountedAttendance(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, Uncounted>> {
  const found = new Map<string, Uncounted>();
  if (personIds.length === 0) return found;
  const attended = await s.tx
    .select({
      personId: learningNominations.personId,
      sessionId: learningSessions.id,
      trainingId: learningSessions.trainingId,
      startsAt: learningSessions.startsAt,
    })
    .from(learningNominations)
    .innerJoin(learningSessions, eq(learningSessions.id, learningNominations.sessionId))
    .where(
      and(
        eq(learningNominations.orgId, s.actor.orgId),
        inArray(learningNominations.personId, [...personIds]),
        eq(learningNominations.attendance, 'attended'),
        eq(learningNominations.status, 'nominated'),
      ),
    )
    .orderBy(asc(learningSessions.startsAt));
  if (attended.length === 0) return found;
  const rows = await s.tx
    .select()
    .from(learningAssignments)
    .where(
      and(
        eq(learningAssignments.orgId, s.actor.orgId),
        inArray(learningAssignments.personId, [...new Set(attended.map((a) => a.personId))]),
      ),
    );
  const tests = await s.tx
    .select({ trainingId: learningAssessments.trainingId })
    .from(learningAssessments)
    .where(and(eq(learningAssessments.orgId, s.actor.orgId), eq(learningAssessments.active, true)));
  const assessed = new Set(tests.map((t) => t.trainingId));
  const timezone = await orgTimezone(s);
  const today = await orgToday(s);
  const rules = await s.tx
    .select()
    .from(learningRules)
    .where(eq(learningRules.orgId, s.actor.orgId));
  const fallback = (await readSettings(s))?.creditMonths ?? 0;
  const seats = await seatedPeople(s, today);
  for (const open of rows) {
    if (open.completedOn || open.cancelledOn || assessed.has(open.trainingId)) continue;
    const same = rows.filter(
      (r) => r.personId === open.personId && r.trainingId === open.trainingId,
    );
    const counted = new Set(same.map((r) => r.completionRef));
    const months = creditMonths(rules, open, seats.get(open.personId), today, fallback);
    const lastDone = same.reduce(
      (last, r) => ((r.completedOn ?? '') > last ? r.completedOn! : last),
      '',
    );
    for (const a of attended) {
      if (a.personId !== open.personId || a.trainingId !== open.trainingId) continue;
      const heldOn = businessDate(timezone, a.startsAt);
      // In order of date, so the latest one that qualifies is kept.
      const fresh = addMonths(heldOn, months) > today;
      if (fresh && heldOn < open.assignedOn && heldOn > lastDone && !counted.has(a.sessionId)) {
        found.set(open.id, { sessionId: a.sessionId, heldOn });
      }
    }
  }
  return found;
}

/**
 * The training administrator counts a session attended before the assignment was made: done on the
 * day of the session. Never for themself.
 */
export async function creditAttendance(
  s: ScopedSession,
  input: { assignmentId: string; sessionId: string },
): Promise<void> {
  requireOrgWide(s, p['learning.session.manage']);
  await lockAssignments(s, [input.assignmentId]);
  const [row] = await s.tx
    .select()
    .from(learningAssignments)
    .where(
      and(
        eq(learningAssignments.orgId, s.actor.orgId),
        eq(learningAssignments.id, input.assignmentId),
      ),
    );
  if (!row) throw new NotFoundError();
  const own = await ownPersonOrNull(s);
  if (own?.personId === row.personId) throw new AccessDeniedError('errors.learning.ownAttendance');
  const credit = (await uncountedAttendance(s, [row.personId])).get(row.id);
  if (credit?.sessionId !== input.sessionId) {
    throw new ConflictError('errors.learning.nothingToCredit');
  }
  await s.tx
    .update(learningAssignments)
    .set({ completedOn: credit.heldOn, completionKind: 'session', completionRef: input.sessionId })
    .where(eq(learningAssignments.id, row.id));
  await audit(s, 'credit_attendance', AUDIT.assignment, row.id, {
    personId: row.personId,
    sessionId: input.sessionId,
    on: credit.heldOn,
  });
}

/** Assignments of the given people (cancelled ones left out), newest due first within a state. */
export async function assignmentsOf(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<AssignmentView[]> {
  if (personIds.length === 0) return [];
  const rows = await s.tx
    .select({ row: learningAssignments, training: learningTrainings })
    .from(learningAssignments)
    .innerJoin(learningTrainings, eq(learningTrainings.id, learningAssignments.trainingId))
    .where(
      and(
        eq(learningAssignments.orgId, s.actor.orgId),
        inArray(learningAssignments.personId, [...personIds]),
        isNull(learningAssignments.cancelledOn),
      ),
    )
    .orderBy(asc(learningAssignments.dueOn), desc(learningAssignments.cycle));
  const items = await s.tx
    .select({ trainingId: learningCourseItems.trainingId })
    .from(learningCourseItems)
    .where(and(eq(learningCourseItems.orgId, s.actor.orgId), eq(learningCourseItems.active, true)));
  const tests = await s.tx
    .select({ trainingId: learningAssessments.trainingId })
    .from(learningAssessments)
    .where(and(eq(learningAssessments.orgId, s.actor.orgId), eq(learningAssessments.active, true)));
  const withItems = new Set(items.map((i) => i.trainingId));
  const assessed = new Set(tests.map((t) => t.trainingId));
  const today = await orgToday(s);
  const soon = await dueSoonDays(s);
  const uncounted = await uncountedAttendance(s, personIds);
  return rows.map(({ row, training }) => ({
    id: row.id,
    personId: row.personId,
    trainingId: row.trainingId,
    trainingName: training.name,
    category: training.category as TrainingCategory,
    cycle: row.cycle,
    assignedOn: row.assignedOn,
    dueOn: row.dueOn,
    completedOn: row.completedOn,
    state: assignmentState(row, today, soon),
    source: row.source as AssignmentView['source'],
    onScreen: withItems.has(row.trainingId) || assessed.has(row.trainingId),
    assessed: assessed.has(row.trainingId),
    uncounted: uncounted.get(row.id) ?? null,
  }));
}

export async function assignmentsOfPerson(
  s: ScopedSession,
  personId: string,
): Promise<AssignmentView[]> {
  await requireOwnOrInScope(s, personId, p['learning.record.read']);
  return assignmentsOf(s, [personId]);
}

export interface TrackingRow {
  id: string;
  personId: string;
  personName: string;
  department: string;
  trainingId: string;
  trainingName: string;
  category: TrainingCategory;
  state: AssignmentState;
  dueOn: string;
  completedOn: string | null;
  inTeam: boolean;
}

export interface Tracking {
  rows: TrackingRow[];
  counts: Record<'assigned' | 'due' | 'done' | 'overdue', number>;
  /** The viewer's reach goes beyond their own reporting line. */
  companyView: boolean;
  /** Somebody in their reach reports to them: only then is there a team to look at. */
  hasTeam: boolean;
}

export interface TrackingInput {
  view: 'team' | 'company';
  trainingId?: string | undefined;
}

/**
 * Where every assignment stands, for the viewer's reporting line or for everyone in their scope.
 * A person's earlier cycle is left out once a newer one exists.
 */
export async function tracking(s: ScopedSession, input: TrackingInput): Promise<Tracking> {
  requirePermission(s, p['learning.record.read']);
  const reach = await peopleInScope(s, p['learning.record.read']);
  const own = await ownPersonOrNull(s);
  if (own) reach.delete(own.personId);
  const line = await lineOfActor(s);
  const companyView = [...reach.keys()].some((id) => !line.has(id));
  const hasTeam = [...reach.keys()].some((id) => line.has(id));
  const ids = [...reach.keys()].filter((id) => input.view === 'company' || line.has(id));
  const all = await assignmentsOf(s, ids);
  const latest = new Map<string, AssignmentView>();
  for (const a of all) {
    const key = `${a.personId}:${a.trainingId}`;
    const seen = latest.get(key);
    if (!seen || a.cycle > seen.cycle) latest.set(key, a);
  }
  const seats = await seatedPeople(s, await orgToday(s));
  const depts = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId));
  const deptName = new Map(depts.map((d) => [d.id, d.name]));
  const rank = { overdue: 0, due: 1, assigned: 2, done: 3, cancelled: 4 };
  const rows = [...latest.values()]
    .filter((a) => !input.trainingId || a.trainingId === input.trainingId)
    .map((a) => ({
      id: a.id,
      personId: a.personId,
      personName: reach.get(a.personId) ?? '',
      department: deptName.get(seats.get(a.personId)?.departmentId ?? '') ?? '',
      trainingId: a.trainingId,
      trainingName: a.trainingName,
      category: a.category,
      state: a.state,
      dueOn: a.dueOn,
      completedOn: a.completedOn,
      inTeam: line.has(a.personId),
    }))
    .sort(
      (a, b) =>
        rank[a.state] - rank[b.state] ||
        a.dueOn.localeCompare(b.dueOn) ||
        a.personName.localeCompare(b.personName),
    );
  const counts = { assigned: 0, due: 0, done: 0, overdue: 0 };
  for (const row of rows) if (row.state !== 'cancelled') counts[row.state] += 1;
  return { rows, counts, companyView, hasTeam };
}

export interface AssignInput {
  personIds: string[];
  trainingId: string;
  dueOn: string;
}

/** Assigns a training by hand. Someone who already has it open is left as they are. */
export async function assignTraining(
  s: ScopedSession,
  input: AssignInput,
): Promise<{ assigned: number; skipped: number }> {
  requirePermission(s, p['learning.assignment.manage']);
  const training = await findTraining(s, input.trainingId);
  if (!training.active) throw new ValidationError('errors.learning.notInCatalogue');
  const today = await orgToday(s);
  if (input.dueOn < today) throw new ValidationError('errors.learning.dueInPast');
  const ids = [...new Set(input.personIds)];
  if (ids.length === 0) throw new ValidationError('errors.learning.nobodyChosen');
  const seats = await seatedPeople(s, today);
  const own = await ownPersonOrNull(s);
  let assigned = 0;
  let skipped = 0;
  for (const personId of ids) {
    await requireInScope(s, personId, p['learning.assignment.manage']);
    // The job closes what is open for someone with no seat, so none is opened for them.
    if (!seats.has(personId)) throw new ValidationError('errors.learning.noSeat');
    const rows = await s.tx
      .select()
      .from(learningAssignments)
      .where(
        and(
          eq(learningAssignments.orgId, s.actor.orgId),
          eq(learningAssignments.personId, personId),
          eq(learningAssignments.trainingId, input.trainingId),
        ),
      )
      .orderBy(desc(learningAssignments.cycle));
    // Any open round, not only the last: an earlier one can have been opened again.
    if (rows.some((row) => !row.completedOn && !row.cancelledOn)) {
      skipped += 1;
      continue;
    }
    const latest = rows[0];
    // Given again after a person's decision took it back is somebody else's to do, never one's own.
    if (own?.personId === personId && (await takenBack(s, rows))) {
      throw new AccessDeniedError('errors.learning.ownAssignment');
    }
    // Always a new row, also after one that was closed: its own dates, attempts and progress.
    const [made] = await s.tx
      .insert(learningAssignments)
      .values({
        orgId: s.actor.orgId,
        personId,
        trainingId: input.trainingId,
        source: 'manual',
        cycle: (latest?.cycle ?? 0) + 1,
        assignedOn: today,
        dueOn: input.dueOn,
        assignedBy: s.actor.userId,
      })
      .returning({ id: learningAssignments.id });
    const id = made!.id;
    assigned += 1;
    await audit(s, 'assign', AUDIT.assignment, id, {
      personId,
      trainingId: input.trainingId,
      dueOn: input.dueOn,
    });
    const userId = seats.get(personId)?.userId;
    if (userId) {
      await send(s, {
        event: learningEvents.assigned,
        recipients: [userId],
        vars: { training: training.name, due: input.dueOn },
        link: { path: PATHS.mine },
      });
    }
  }
  return { assigned, skipped };
}

/**
 * Whether a person's decision stands against a round since the last completed one (newest first):
 * it was taken back by hand, or closed for a rule the viewer themself ended. What the system closed
 * otherwise (the person left, no rule asked, two rounds folded) took nobody's decision.
 */
async function takenBack(
  s: ScopedSession,
  rounds: readonly (typeof learningAssignments.$inferSelect)[],
): Promise<boolean> {
  const done = rounds.findIndex((r) => r.completedOn);
  const closed = (done === -1 ? rounds : rounds.slice(0, done)).filter((r) => r.cancelledOn);
  if (closed.some((r) => r.cancelledWhy === 'hand' || r.cancelledWhy === null)) return true;
  const ruleIds = closed.flatMap((r) => (r.cancelledWhy === 'rule' && r.ruleId ? [r.ruleId] : []));
  if (ruleIds.length === 0 || !s.actor.userId) return false;
  const ended = await s.tx
    .select({ id: learningRules.id })
    .from(learningRules)
    .where(
      and(
        eq(learningRules.orgId, s.actor.orgId),
        inArray(learningRules.id, ruleIds),
        isNotNull(learningRules.effectiveTo),
        eq(learningRules.updatedBy, s.actor.userId),
      ),
    )
    .limit(1);
  return ended.length > 0;
}

/** Takes back a hand-made assignment that is still open (a rule's ends by ending the rule). */
export async function cancelAssignment(s: ScopedSession, id: string): Promise<void> {
  requirePermission(s, p['learning.assignment.manage']);
  const [row] = await s.tx
    .select()
    .from(learningAssignments)
    .where(and(eq(learningAssignments.orgId, s.actor.orgId), eq(learningAssignments.id, id)));
  if (!row) throw new NotFoundError();
  await requireInScope(s, row.personId, p['learning.assignment.manage']);
  if ((await ownPersonOrNull(s))?.personId === row.personId) {
    throw new AccessDeniedError('errors.learning.ownAssignment');
  }
  if (row.source === 'rule' || row.completedOn || row.cancelledOn) {
    throw new ConflictError('errors.learning.cannotCancel');
  }
  const done = await s.tx
    .update(learningAssignments)
    .set({ cancelledOn: await orgToday(s), cancelledWhy: 'hand' })
    .where(and(eq(learningAssignments.id, id), isNull(learningAssignments.completedOn)))
    .returning({ id: learningAssignments.id });
  if (done.length === 0) throw new ConflictError('errors.learning.cannotCancel');
  await closeAttempts(s, id);
  await audit(s, 'cancel', AUDIT.assignment, id, { personId: row.personId });
}

/**
 * Locks assignments before anything that hangs on them. One order everywhere: an assessment, then
 * assignments (by id), then attempts; so a submit, a cancel, the job and a question edit never
 * wait for each other in a circle.
 */
export async function lockAssignments(s: ScopedSession, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await s.tx
    .select({ id: learningAssignments.id })
    .from(learningAssignments)
    .where(
      and(eq(learningAssignments.orgId, s.actor.orgId), inArray(learningAssignments.id, [...ids])),
    )
    .orderBy(asc(learningAssignments.id))
    .for('update');
}

/**
 * Closes the attempts still open on an assignment that is no longer in hand: they can no longer be
 * sent, and they do not count against the limit. A closed attempt has a time but no answers.
 */
export async function closeAttempts(s: ScopedSession, assignmentId: string): Promise<void> {
  await s.tx
    .update(learningAttempts)
    .set({ submittedAt: new Date(), passed: false })
    .where(
      and(
        eq(learningAttempts.orgId, s.actor.orgId),
        eq(learningAttempts.assignmentId, assignmentId),
        isNull(learningAttempts.submittedAt),
      ),
    );
}

/**
 * Marks the person's open assignment of a training done. Callers have already checked who is acting
 * and why the training counts as done. Only the round the date falls in: something done before a
 * round was assigned does not count for it. Returns the assignment, or null when none was open.
 */
export async function completeAssignment(
  s: ScopedSession,
  input: {
    personId: string;
    trainingId: string;
    on: string;
    kind: CompletionKind;
    ref: string;
    /** The one assignment it may complete (an assessment attempt belongs to one). */
    assignmentId?: string | undefined;
  },
): Promise<string | null> {
  const [row] = await s.tx
    .select()
    .from(learningAssignments)
    .where(
      and(
        eq(learningAssignments.orgId, s.actor.orgId),
        eq(learningAssignments.personId, input.personId),
        eq(learningAssignments.trainingId, input.trainingId),
        isNull(learningAssignments.completedOn),
        isNull(learningAssignments.cancelledOn),
        lte(learningAssignments.assignedOn, input.on),
        ...(input.assignmentId ? [eq(learningAssignments.id, input.assignmentId)] : []),
      ),
    )
    .orderBy(desc(learningAssignments.cycle))
    .limit(1)
    .for('update');
  if (!row) return null;
  await s.tx
    .update(learningAssignments)
    .set({ completedOn: input.on, completionKind: input.kind, completionRef: input.ref })
    .where(eq(learningAssignments.id, row.id));
  await audit(s, 'complete', AUDIT.assignment, row.id, {
    personId: input.personId,
    kind: input.kind,
    on: input.on,
  });
  return row.id;
}

/**
 * Undoes a completion that a session gave, when its attendance is corrected to "absent": the round
 * is open again with the date it had. If the next round had already been assigned on the strength
 * of that completion, there is still one open round, not two: the next one takes over the old
 * assignment and due dates, so what was owed stays owed, and the old row is folded into it.
 */
export async function reopenCompletion(
  s: ScopedSession,
  input: { personId: string; ref: string },
): Promise<void> {
  const rows = await s.tx
    .update(learningAssignments)
    .set({ completedOn: null, completionKind: null, completionRef: null })
    .where(
      and(
        eq(learningAssignments.orgId, s.actor.orgId),
        eq(learningAssignments.personId, input.personId),
        eq(learningAssignments.completionRef, input.ref),
      ),
    )
    .returning({
      id: learningAssignments.id,
      trainingId: learningAssignments.trainingId,
      cycle: learningAssignments.cycle,
      assignedOn: learningAssignments.assignedOn,
      dueOn: learningAssignments.dueOn,
    });
  for (const row of rows) {
    await audit(s, 'reopen', AUDIT.assignment, row.id, { personId: input.personId });
    const [later] = await s.tx
      .select()
      .from(learningAssignments)
      .where(
        and(
          eq(learningAssignments.orgId, s.actor.orgId),
          eq(learningAssignments.personId, input.personId),
          eq(learningAssignments.trainingId, row.trainingId),
          gt(learningAssignments.cycle, row.cycle),
          isNull(learningAssignments.cancelledOn),
        ),
      )
      .orderBy(desc(learningAssignments.cycle))
      .limit(1);
    if (!later) continue;
    // A later round already done shows they have taken it since: the old one is only folded in.
    if (!later.completedOn) {
      const dueOn = row.dueOn < later.dueOn ? row.dueOn : later.dueOn;
      await s.tx
        .update(learningAssignments)
        .set({ assignedOn: row.assignedOn, dueOn })
        .where(eq(learningAssignments.id, later.id));
      await audit(s, 'redate', AUDIT.assignment, later.id, { dueOn });
    }
    await s.tx
      .update(learningAssignments)
      .set({ cancelledOn: await orgToday(s), cancelledWhy: 'folded' })
      .where(eq(learningAssignments.id, row.id));
    await closeAttempts(s, row.id);
    await audit(s, 'cancel', AUDIT.assignment, row.id, { personId: input.personId });
  }
}
