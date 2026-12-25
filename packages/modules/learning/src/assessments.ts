import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull } from '@solarhr/db/orm';
import {
  departments,
  learningAssessments,
  learningAssignments,
  learningAttempts,
  learningQuestionKeys,
  learningQuestions,
  people,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  businessDate,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { generateDocument, getPublishedVersion, type PdfRenderer } from '@solarhr/core/templates';
import { type DocumentDeps } from '@solarhr/core/documents';
import { AUDIT, ATTEMPT_OWNER, PASS_DOCUMENT_TYPE, PASS_TEMPLATE_KEY, PATHS } from './constants';
import {
  audit,
  orgTimezone,
  inScope,
  orgToday,
  originalFile,
  ownPerson,
  ownPersonOrNull,
  requireOwnOrInScope,
  requirePermission,
  seatedPeople,
  send,
  trustedSession,
  type SeatedPerson,
  requireOrgWide,
} from './context';
import { findTraining } from './catalogue';
import { completeAssignment, lockAssignments } from './assignments';
import { learningEvents } from './events';
import { learningPermissions as p } from './permissions';
import { now as clockNow } from './clock';
import { markAttempt } from './pure';

type AssessmentRow = typeof learningAssessments.$inferSelect;
type AttemptRow = typeof learningAttempts.$inferSelect;

export interface QuestionOption {
  id: string;
  text: string;
}

/** A question as the person taking it gets it: no field says which option is right. */
export interface TakerQuestion {
  id: string;
  text: string;
  multiple: boolean;
  options: QuestionOption[];
}

async function findAssessment(
  s: ScopedSession,
  trainingId: string,
  lock?: 'update',
): Promise<AssessmentRow | null> {
  const query = s.tx
    .select()
    .from(learningAssessments)
    .where(
      and(
        eq(learningAssessments.orgId, s.actor.orgId),
        eq(learningAssessments.trainingId, trainingId),
      ),
    );
  const [row] = lock ? await query.for(lock) : await query;
  return row ?? null;
}

export interface AdminAssessment {
  passPercent: number;
  attemptsAllowed: number;
  active: boolean;
  questions: (TakerQuestion & { correct: string[]; active: boolean; sortOrder: number })[];
}

/** The question bank with its answers, for whoever sets it up. */
export async function adminAssessment(
  s: ScopedSession,
  trainingId: string,
): Promise<AdminAssessment | null> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const assessment = await findAssessment(s, trainingId);
  if (!assessment) return null;
  const rows = await s.tx
    .select({ question: learningQuestions, correct: learningQuestionKeys.correct })
    .from(learningQuestions)
    .innerJoin(learningQuestionKeys, eq(learningQuestionKeys.questionId, learningQuestions.id))
    .where(
      and(
        eq(learningQuestions.orgId, s.actor.orgId),
        eq(learningQuestions.assessmentId, assessment.id),
      ),
    )
    .orderBy(asc(learningQuestions.sortOrder), asc(learningQuestions.createdAt));
  return {
    passPercent: assessment.passPercent,
    attemptsAllowed: assessment.attemptsAllowed,
    active: assessment.active,
    questions: rows.map(({ question, correct }) => ({
      id: question.id,
      text: question.text,
      multiple: question.multiple,
      options: question.options,
      correct,
      active: question.active,
      sortOrder: question.sortOrder,
    })),
  };
}

export interface AssessmentInput {
  trainingId: string;
  passPercent: number;
  attemptsAllowed: number;
  active: boolean;
}

export async function saveAssessment(s: ScopedSession, input: AssessmentInput): Promise<void> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  await findTraining(s, input.trainingId);
  const { passPercent, attemptsAllowed, active } = input;
  if (
    !Number.isInteger(passPercent) ||
    passPercent < 1 ||
    passPercent > 100 ||
    !Number.isInteger(attemptsAllowed) ||
    attemptsAllowed < 1
  ) {
    throw new ValidationError('errors.learning.badAssessment');
  }
  const [row] = await s.tx
    .insert(learningAssessments)
    .values({
      orgId: s.actor.orgId,
      trainingId: input.trainingId,
      passPercent,
      attemptsAllowed,
      active,
      createdBy: s.actor.userId,
    })
    .onConflictDoUpdate({
      target: [learningAssessments.orgId, learningAssessments.trainingId],
      set: { passPercent, attemptsAllowed, active, updatedBy: s.actor.userId },
    })
    .returning({ id: learningAssessments.id });
  await audit(s, 'save', AUDIT.assessment, row!.id, { passPercent, attemptsAllowed, active });
}

export interface QuestionInput {
  id?: string | undefined;
  trainingId: string;
  text: string;
  /** The choices in order; `correct` names them by position. */
  options: string[];
  correct: number[];
  sortOrder: number;
  active: boolean;
}

export async function saveQuestion(
  s: ScopedSession,
  input: QuestionInput,
): Promise<{ id: string }> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  // Held while the question changes: no attempt is started or marked half way through.
  const assessment = await findAssessment(s, input.trainingId, 'update');
  if (!assessment) throw new NotFoundError();
  const text = input.text.trim();
  const before = input.id ? await questionWithKey(s, assessment.id, input.id) : null;
  // A choice that stays keeps its id, so a form already open still means what it showed. New ids
  // say nothing about a choice's place, so an id tells the taker nothing.
  const unused = [...(before?.question.options ?? [])];
  const options = input.options.map((o) => {
    const at = unused.findIndex((old) => old.text === o.trim());
    return at >= 0 ? unused.splice(at, 1)[0]! : { id: randomUUID().slice(0, 8), text: o.trim() };
  });
  const correct = [...new Set(input.correct)];
  if (
    !text ||
    options.length < 2 ||
    options.some((o) => !o.text) ||
    correct.length < 1 ||
    correct.some((i) => !Number.isInteger(i) || i < 0 || i >= options.length)
  ) {
    throw new ValidationError('errors.learning.badQuestion');
  }
  const values = {
    text,
    options,
    multiple: correct.length > 1,
    sortOrder: input.sortOrder,
    active: input.active,
  };
  let id = input.id;
  if (id) {
    const [row] = await s.tx
      .update(learningQuestions)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(
        and(
          eq(learningQuestions.orgId, s.actor.orgId),
          eq(learningQuestions.id, id),
          eq(learningQuestions.assessmentId, assessment.id),
        ),
      )
      .returning({ id: learningQuestions.id });
    if (!row) throw new NotFoundError();
  } else {
    const [row] = await s.tx
      .insert(learningQuestions)
      .values({
        orgId: s.actor.orgId,
        assessmentId: assessment.id,
        ...values,
        createdBy: s.actor.userId,
      })
      .returning({ id: learningQuestions.id });
    id = row!.id;
  }
  const keys = correct.sort((a, b) => a - b).map((i) => options[i]!.id);
  await s.tx
    .insert(learningQuestionKeys)
    .values({ orgId: s.actor.orgId, questionId: id, correct: keys, createdBy: s.actor.userId })
    .onConflictDoUpdate({
      target: [learningQuestionKeys.orgId, learningQuestionKeys.questionId],
      set: { correct: keys, updatedBy: s.actor.userId },
    });
  // The audit trail says a question changed, never which answer is right.
  await audit(s, input.id ? 'update' : 'create', AUDIT.assessment, assessment.id, {
    questionId: id,
  });
  const changed =
    before !== null &&
    (before.question.text !== text ||
      unused.length > 0 ||
      options.length !== before.question.options.length ||
      before.correct.length !== keys.length ||
      keys.some((k) => !before.correct.includes(k)) ||
      (before.question.active && !input.active));
  if (changed) await closeForChange(s, assessment, id);
  return { id };
}

async function questionWithKey(s: ScopedSession, assessmentId: string, id: string) {
  const [row] = await s.tx
    .select({ question: learningQuestions, correct: learningQuestionKeys.correct })
    .from(learningQuestions)
    .innerJoin(learningQuestionKeys, eq(learningQuestionKeys.questionId, learningQuestions.id))
    .where(
      and(
        eq(learningQuestions.orgId, s.actor.orgId),
        eq(learningQuestions.id, id),
        eq(learningQuestions.assessmentId, assessmentId),
      ),
    );
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * Closes, without counting, the open attempts that show a question which has really changed, and
 * tells the people: an edit never costs anyone an attempt.
 */
async function closeForChange(
  s: ScopedSession,
  assessment: AssessmentRow,
  questionId: string,
): Promise<void> {
  const open = await s.tx
    .select()
    .from(learningAttempts)
    .where(
      and(
        eq(learningAttempts.orgId, s.actor.orgId),
        eq(learningAttempts.assessmentId, assessment.id),
        isNull(learningAttempts.submittedAt),
      ),
    );
  const hit = open.filter((a) => a.questionIds.includes(questionId));
  if (hit.length === 0) return;
  await lockAssignments(
    s,
    hit.flatMap((a) => (a.assignmentId ? [a.assignmentId] : [])),
  );
  const closed = await s.tx
    .update(learningAttempts)
    .set({ submittedAt: clockNow(), passed: false })
    .where(
      and(
        inArray(
          learningAttempts.id,
          hit.map((a) => a.id),
        ),
        isNull(learningAttempts.submittedAt),
      ),
    )
    .returning({ id: learningAttempts.id, personId: learningAttempts.personId });
  if (closed.length === 0) return;
  const training = await findTraining(s, assessment.trainingId);
  const users = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(
          people.id,
          closed.map((c) => c.personId),
        ),
      ),
    );
  for (const attempt of closed) {
    await audit(s, 'close', AUDIT.attempt, attempt.id, { why: 'question changed' });
  }
  const recipients = users.flatMap((u) => (u.userId ? [u.userId] : []));
  if (recipients.length > 0) {
    await send(s, {
      event: learningEvents.attemptClosed,
      recipients,
      vars: { training: training.name },
      link: { path: PATHS.mine },
    });
  }
}

/** The assignment an attempt counts against: the open one, or else the latest. */
async function currentAssignment(
  s: ScopedSession,
  personId: string,
  trainingId: string,
  lock?: 'update',
) {
  const query = s.tx
    .select()
    .from(learningAssignments)
    .where(
      and(
        eq(learningAssignments.orgId, s.actor.orgId),
        eq(learningAssignments.personId, personId),
        eq(learningAssignments.trainingId, trainingId),
        isNull(learningAssignments.cancelledOn),
      ),
    )
    .orderBy(desc(learningAssignments.cycle))
    .limit(1);
  const [row] = lock ? await query.for(lock) : await query;
  return row ?? null;
}

/**
 * The person's attempts that count now, and what was granted on top. One allowance runs from the
 * last time the training was completed until the next, whatever rows come and go in between: taking
 * an assignment back and giving it again starts nothing afresh.
 */
async function attemptsNow(
  s: ScopedSession,
  assessmentId: string,
  personId: string,
  current: { id: string; trainingId: string; cycle: number } | null,
): Promise<{ attempts: AttemptRow[]; granted: number }> {
  if (!current) return { attempts: [], granted: 0 };
  const rounds = await s.tx
    .select()
    .from(learningAssignments)
    .where(
      and(
        eq(learningAssignments.orgId, s.actor.orgId),
        eq(learningAssignments.personId, personId),
        eq(learningAssignments.trainingId, current.trainingId),
      ),
    );
  const lastDone = Math.max(
    0,
    ...rounds.filter((r) => r.completedOn && r.cycle < current.cycle).map((r) => r.cycle),
  );
  const together = rounds.filter((r) => r.cycle > lastDone);
  const ids = new Set(together.map((r) => r.id));
  const rows = await s.tx
    .select()
    .from(learningAttempts)
    .where(
      and(
        eq(learningAttempts.orgId, s.actor.orgId),
        eq(learningAttempts.assessmentId, assessmentId),
        eq(learningAttempts.personId, personId),
      ),
    )
    .orderBy(asc(learningAttempts.attemptNo));
  return {
    // A closed attempt (a time, no answers) was never sent and does not count.
    attempts: rows.filter(
      (r) => ids.has(r.assignmentId ?? '') && !(r.submittedAt && r.answers === null),
    ),
    granted: together.reduce((sum, r) => sum + r.extraAttempts, 0),
  };
}

export interface MyAssessment {
  trainingId: string;
  trainingName: string;
  passPercent: number;
  attemptsAllowed: number;
  attemptsUsed: number;
  questionCount: number;
  passed: boolean;
  /** An attempt needs an assignment to count for. */
  assigned: boolean;
  /** The round in hand is complete (a session or the course counted): nothing to start. */
  done: boolean;
  lastScorePercent: number | null;
  /** The passed attempt, whose certificate can be downloaded. */
  passedAttemptId: string | null;
  /** An attempt started and not yet submitted, with its questions. */
  open: { attemptId: string; questions: TakerQuestion[] } | null;
}

async function questionsByIds(s: ScopedSession, ids: string[]): Promise<TakerQuestion[]> {
  if (ids.length === 0) return [];
  // The answers live in another table that this read does not touch.
  const rows = await s.tx
    .select({
      id: learningQuestions.id,
      text: learningQuestions.text,
      multiple: learningQuestions.multiple,
      options: learningQuestions.options,
    })
    .from(learningQuestions)
    .where(and(eq(learningQuestions.orgId, s.actor.orgId), inArray(learningQuestions.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row
      ? [{ id: row.id, text: row.text, multiple: row.multiple, options: row.options }]
      : [];
  });
}

export async function myAssessment(
  s: ScopedSession,
  trainingId: string,
): Promise<MyAssessment | null> {
  requirePermission(s, p['learning.self.use']);
  const own = await ownPersonOrNull(s);
  const training = await findTraining(s, trainingId);
  const assessment = await findAssessment(s, trainingId);
  // A login with no employee record takes no assessment: the screen then shows none.
  if (!own || !assessment?.active) return null;
  const assignment = await currentAssignment(s, own.personId, trainingId);
  const { attempts, granted } = await attemptsNow(s, assessment.id, own.personId, assignment);
  const open = attempts.find((a) => !a.submittedAt && a.assignmentId === assignment?.id);
  const passed = attempts.find((a) => a.passed);
  const submitted = attempts.filter((a) => a.submittedAt);
  const bank = await s.tx
    .select({ id: learningQuestions.id })
    .from(learningQuestions)
    .where(
      and(
        eq(learningQuestions.orgId, s.actor.orgId),
        eq(learningQuestions.assessmentId, assessment.id),
        eq(learningQuestions.active, true),
      ),
    );
  return {
    trainingId,
    trainingName: training.name,
    passPercent: assessment.passPercent,
    attemptsAllowed: assessment.attemptsAllowed + granted,
    attemptsUsed: attempts.length,
    assigned: assignment !== null,
    done: Boolean(assignment?.completedOn),
    questionCount: bank.length,
    passed: Boolean(passed),
    lastScorePercent: submitted.at(-1)?.scorePercent ?? null,
    passedAttemptId: passed?.id ?? null,
    open: open
      ? { attemptId: open.id, questions: await questionsByIds(s, open.questionIds) }
      : null,
  };
}

/** Starts an attempt, or hands back the one already open. */
export async function startAttempt(
  s: ScopedSession,
  trainingId: string,
): Promise<{ attemptId: string; questions: TakerQuestion[] }> {
  requirePermission(s, p['learning.self.use']);
  const own = await ownPerson(s);
  const training = await findTraining(s, trainingId);
  const assessment = await findAssessment(s, trainingId);
  if (!training.active || !assessment?.active) throw new NotFoundError();
  // One start at a time for this person, so two taps cannot open two attempts.
  const [locked] = await s.tx
    .select({ id: learningAssessments.id })
    .from(learningAssessments)
    .where(eq(learningAssessments.id, assessment.id))
    .for('update');
  if (!locked) throw new NotFoundError();
  const assignment = await currentAssignment(s, own.personId, trainingId, 'update');
  if (!assignment) throw new ConflictError('errors.learning.notAssigned');
  const { attempts, granted } = await attemptsNow(s, assessment.id, own.personId, assignment);
  if (assignment.completedOn) throw new ConflictError('errors.learning.alreadyPassed');
  const open = attempts.find((a) => !a.submittedAt && a.assignmentId === assignment.id);
  if (open) return { attemptId: open.id, questions: await questionsByIds(s, open.questionIds) };
  if (attempts.some((a) => a.passed)) throw new ConflictError('errors.learning.alreadyPassed');
  if (attempts.length >= assessment.attemptsAllowed + granted) {
    throw new ConflictError('errors.learning.noAttemptsLeft');
  }
  const bank = await s.tx
    .select({ id: learningQuestions.id })
    .from(learningQuestions)
    .where(
      and(
        eq(learningQuestions.orgId, s.actor.orgId),
        eq(learningQuestions.assessmentId, assessment.id),
        eq(learningQuestions.active, true),
      ),
    )
    .orderBy(asc(learningQuestions.sortOrder), asc(learningQuestions.createdAt));
  if (bank.length === 0) throw new ConflictError('errors.learning.noQuestions');
  const all = await s.tx
    .select({ no: learningAttempts.attemptNo })
    .from(learningAttempts)
    .where(
      and(
        eq(learningAttempts.assessmentId, assessment.id),
        eq(learningAttempts.personId, own.personId),
      ),
    );
  const questionIds = bank.map((q) => q.id);
  const [row] = await s.tx
    .insert(learningAttempts)
    .values({
      orgId: s.actor.orgId,
      assessmentId: assessment.id,
      personId: own.personId,
      assignmentId: assignment.id,
      attemptNo: Math.max(0, ...all.map((a) => a.no)) + 1,
      questionIds,
      startedAt: clockNow(),
    })
    .returning({ id: learningAttempts.id });
  await audit(s, 'start', AUDIT.attempt, row!.id, { trainingId });
  return { attemptId: row!.id, questions: await questionsByIds(s, questionIds) };
}

export interface AttemptResult {
  scorePercent: number;
  passed: boolean;
  attemptsLeft: number;
}

/** Marks an attempt on the server. The person learns the score, never which answers were right. */
export async function submitAttempt(
  s: ScopedSession,
  input: { attemptId: string; answers: Record<string, string[]> },
): Promise<AttemptResult> {
  requirePermission(s, p['learning.self.use']);
  const own = await ownPerson(s);
  const seen = await findAttempt(s, input.attemptId);
  if (seen.personId !== own.personId) throw new NotFoundError();
  // The one lock order (see lockAssignments): the assessment, the assignment, then the attempt.
  const [assessment] = await s.tx
    .select()
    .from(learningAssessments)
    .where(eq(learningAssessments.id, seen.assessmentId))
    .for('share');
  if (!assessment) throw new NotFoundError();
  await lockAssignments(s, seen.assignmentId ? [seen.assignmentId] : []);
  const [attempt] = await s.tx
    .select()
    .from(learningAttempts)
    .where(and(eq(learningAttempts.orgId, s.actor.orgId), eq(learningAttempts.id, input.attemptId)))
    .for('update');
  if (!attempt) throw new NotFoundError();
  if (attempt.submittedAt) {
    // Closed unsent (no answers), or already marked.
    throw new ConflictError(
      attempt.answers === null
        ? 'errors.learning.attemptClosed'
        : 'errors.learning.alreadySubmitted',
    );
  }
  // Only the attempt of the round in hand, of a training still offered, can be sent.
  const training = await findTraining(s, assessment.trainingId);
  const assignment = await currentAssignment(s, own.personId, assessment.trainingId);
  if (
    !training.active ||
    !assessment.active ||
    !assignment ||
    assignment.completedOn ||
    assignment.id !== attempt.assignmentId
  ) {
    throw new ConflictError('errors.learning.attemptClosed');
  }
  const keys = await s.tx
    .select({
      questionId: learningQuestionKeys.questionId,
      correct: learningQuestionKeys.correct,
    })
    .from(learningQuestionKeys)
    .where(inArray(learningQuestionKeys.questionId, attempt.questionIds));
  // Only the questions asked are kept, so nothing else travels into the record.
  const answers = Object.fromEntries(
    attempt.questionIds.map((id) => [id, [...new Set(input.answers[id] ?? [])].slice(0, 20)]),
  );
  const marked = markAttempt(
    attempt.questionIds,
    answers,
    new Map(keys.map((k) => [k.questionId, k.correct])),
    assessment.passPercent,
  );
  await s.tx
    .update(learningAttempts)
    .set({
      answers,
      scorePercent: marked.scorePercent,
      passed: marked.passed,
      submittedAt: clockNow(),
    })
    .where(eq(learningAttempts.id, attempt.id));
  // The score is not written to the audit trail: only who may read scores sees them.
  await audit(s, 'submit', AUDIT.attempt, attempt.id, { passed: marked.passed });
  const used = await attemptsNow(s, assessment.id, own.personId, assignment);
  if (marked.passed) {
    await completeAssignment(s, {
      personId: own.personId,
      trainingId: assessment.trainingId,
      on: await orgToday(s),
      kind: 'assessment',
      ref: attempt.id,
      assignmentId: assignment.id,
    });
  }
  return {
    scorePercent: marked.scorePercent,
    passed: marked.passed,
    attemptsLeft: Math.max(0, assessment.attemptsAllowed + used.granted - used.attempts.length),
  };
}

async function findAttempt(s: ScopedSession, id: string): Promise<AttemptRow> {
  const [row] = await s.tx
    .select()
    .from(learningAttempts)
    .where(and(eq(learningAttempts.orgId, s.actor.orgId), eq(learningAttempts.id, id)));
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * One more attempt for one person on the round they have in hand, when theirs are used up: the
 * training administrator's decision, audited. The assessment's own limit stays as it is.
 */
export async function grantAttempt(s: ScopedSession, assignmentId: string): Promise<void> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const [assignment] = await s.tx
    .select()
    .from(learningAssignments)
    .where(
      and(eq(learningAssignments.orgId, s.actor.orgId), eq(learningAssignments.id, assignmentId)),
    )
    .for('update');
  if (!assignment) throw new NotFoundError();
  const own = await ownPersonOrNull(s);
  // Nobody gives themself another try.
  if (own?.personId === assignment.personId) throw new AccessDeniedError();
  const assessment = await findAssessment(s, assignment.trainingId);
  if (!assessment?.active || assignment.completedOn || assignment.cancelledOn) {
    throw new ConflictError('errors.learning.noAttemptToGrant');
  }
  const used = await attemptsNow(s, assessment.id, assignment.personId, assignment);
  const allowed = assessment.attemptsAllowed + used.granted;
  if (used.attempts.length < allowed || used.attempts.some((a) => !a.submittedAt)) {
    throw new ConflictError('errors.learning.noAttemptToGrant');
  }
  await s.tx
    .update(learningAssignments)
    .set({ extraAttempts: assignment.extraAttempts + 1 })
    .where(eq(learningAssignments.id, assignment.id));
  await audit(s, 'grant_attempt', AUDIT.assignment, assignment.id, {
    personId: assignment.personId,
    trainingId: assignment.trainingId,
  });
}

/** Why a pass has no certificate to draw yet; null when the worker can draw it. */
async function certificateBlocker(
  s: ScopedSession,
  attempt: AttemptRow,
): Promise<{ legalEntityId: string; seat: SeatedPerson } | null> {
  const seat = (await seatedPeople(s, await orgToday(s))).get(attempt.personId);
  if (!seat?.legalEntityId) return null;
  const published = await getPublishedVersion(trustedSession(s), PASS_TEMPLATE_KEY).then(
    () => true,
    (error: unknown) => {
      if (error instanceof NotFoundError) return false;
      throw error;
    },
  );
  return published ? { legalEntityId: seat.legalEntityId, seat } : null;
}

export interface CertificateSweep {
  drawn: number;
  waiting: number;
  failed: number;
}

/**
 * The worker's run: draws the certificate of every pass that has none. A pass waits while the
 * company has not published the certificate's wording or the person's seat has no legal entity.
 * The attempt row is locked while it is drawn, so two workers draw it once.
 */
export async function runPassCertificates(
  db: Database,
  deps: { renderer: PdfRenderer; now?: () => Date } & DocumentDeps,
): Promise<CertificateSweep> {
  const result: CertificateSweep = { drawn: 0, waiting: 0, failed: 0 };
  const due = await db
    .select({ id: learningAttempts.id, orgId: learningAttempts.orgId })
    .from(learningAttempts)
    .where(and(eq(learningAttempts.passed, true), isNull(learningAttempts.certificateDocumentId)));
  for (const { id, orgId } of due) {
    try {
      const outcome = await withScope(db, systemActor(orgId), async (s) => {
        const [attempt] = await s.tx
          .select()
          .from(learningAttempts)
          .where(eq(learningAttempts.id, id))
          .for('update', { skipLocked: true });
        if (!attempt || attempt.certificateDocumentId) return 'skipped' as const;
        const ready = await certificateBlocker(s, attempt);
        if (!ready) return 'waiting' as const;
        const [assessment] = await s.tx
          .select()
          .from(learningAssessments)
          .where(eq(learningAssessments.id, attempt.assessmentId));
        const training = await findTraining(s, assessment!.trainingId);
        const [dept] = await s.tx
          .select({ name: departments.name })
          .from(departments)
          .where(eq(departments.id, ready.seat.departmentId));
        const passedOn = businessDate(await orgTimezone(s), attempt.submittedAt!);
        const generated = await generateDocument(
          s,
          {
            templateKey: PASS_TEMPLATE_KEY,
            data: {
              employeeName: ready.seat.name,
              positionTitle: ready.seat.title,
              department: dept?.name ?? '',
              trainingName: training.name,
              passedOn,
            },
            legalEntityId: ready.legalEntityId,
            departmentId: ready.seat.departmentId,
            ownerEntityType: ATTEMPT_OWNER,
            ownerEntityId: attempt.id,
            subjectUserId: attempt.personId,
            title: `${training.name} certificate`,
            documentTypeKey: PASS_DOCUMENT_TYPE,
            issueDate: passedOn,
          },
          deps,
        );
        await s.tx
          .update(learningAttempts)
          .set({ certificateDocumentId: generated.documentId })
          .where(eq(learningAttempts.id, attempt.id));
        return 'drawn' as const;
      });
      if (outcome === 'drawn') result.drawn += 1;
      if (outcome === 'waiting') result.waiting += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(`[learning] certificate failed: ${(error as Error).name}`);
    }
  }
  return result;
}

export type PassCertificate =
  | { status: 'ready'; url: string; fileName: string }
  | { status: 'preparing' }
  | { status: 'unavailable' };

/** The certificate of a passed attempt, for the person, their manager and HR. */
export async function passCertificate(
  s: ScopedSession,
  attemptId: string,
  deps: DocumentDeps = {},
): Promise<PassCertificate> {
  requirePermission(s, p['learning.self.use']);
  const attempt = await findAttempt(s, attemptId);
  await requireOwnOrInScope(s, attempt.personId, p['learning.record.read']);
  if (!attempt.passed) throw new NotFoundError();
  if (!attempt.certificateDocumentId) {
    return { status: (await certificateBlocker(s, attempt)) ? 'preparing' : 'unavailable' };
  }
  await audit(s, 'download', AUDIT.attempt, attempt.id);
  const file = await originalFile(trustedSession(s), attempt.certificateDocumentId, deps);
  return { status: 'ready', url: file.url, fileName: file.fileName };
}

export interface ScoreRow {
  attemptId: string;
  trainingName: string;
  date: string;
  scorePercent: number;
  passed: boolean;
}

/**
 * Assessment scores: the person's own, or for whoever holds `learning.score.read` over them (their
 * manager and the training administrator). Anyone else is given nothing: a screen about the person
 * asks without knowing, and an empty answer says no more than "none you may see".
 */
export async function personScores(s: ScopedSession, personId: string): Promise<ScoreRow[]> {
  requirePermission(s, p['learning.self.use']);
  const own = await ownPersonOrNull(s);
  if (own?.personId !== personId && !(await inScope(s, personId, p['learning.score.read']))) {
    return [];
  }
  const rows = await s.tx
    .select()
    .from(learningAttempts)
    .where(and(eq(learningAttempts.orgId, s.actor.orgId), eq(learningAttempts.personId, personId)))
    .orderBy(desc(learningAttempts.startedAt));
  const assessments = await s.tx
    .select()
    .from(learningAssessments)
    .where(eq(learningAssessments.orgId, s.actor.orgId));
  const names = new Map<string, string>();
  for (const a of assessments) names.set(a.id, (await findTraining(s, a.trainingId)).name);
  const timezone = await orgTimezone(s);
  return rows
    .filter((r) => r.submittedAt && r.answers !== null)
    .map((r) => ({
      attemptId: r.id,
      trainingName: names.get(r.assessmentId) ?? '',
      date: businessDate(timezone, r.submittedAt!),
      scorePercent: r.scorePercent ?? 0,
      passed: r.passed ?? false,
    }));
}
