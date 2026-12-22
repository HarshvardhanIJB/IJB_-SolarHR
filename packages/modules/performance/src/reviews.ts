import { and, asc, desc, eq, inArray, ne, or, sql } from '@solarhr/db/orm';
import {
  departments,
  grades,
  performanceAmendments,
  performanceCalibrations,
  performanceCycles,
  performancePeerNominations,
  performanceReviewInputs,
  performanceReviews,
  performanceTemplates,
  people,
  users,
  type PerformanceCycleRow,
  type PerformanceReviewInputRow,
  type PerformanceReviewRow,
  type PerformanceTemplateRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  notify,
  type ScopedSession,
} from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { AUDIT, type CycleStage, type CycleStatus, type InputKind } from './constants';
import { now as clockNow } from './clock';
import { goalsOfPerson, type GoalView } from './goals';
import {
  inScope,
  orgToday,
  ownPersonOrNull,
  personNames,
  seatBook,
  userOf,
  type OwnPerson,
} from './context';
import { performanceEvents } from './events';
import { performancePermissions as p } from './permissions';
import {
  currentStage,
  isRatingOf,
  labelOf,
  missingAnswers,
  peerAnswersOpenToPerson,
  visibleTo,
  type RatingStep,
  type Relation,
  type TemplateQuestion,
  type Visible,
} from './pure';

/*
 * Reviews: what a person, their manager, their peers and HR read and write of one review in one
 * cycle. Every read goes through `visibleTo` (pure/visibility.ts): the person never sees the
 * manager's words or rating, the peers' answers or the calibration before HR releases the cycle,
 * peers are anonymous unless the template says named, and nobody reviews themselves.
 */

export interface InputView {
  kind: InputKind;
  status: 'draft' | 'submitted';
  answers: Record<string, string>;
  rating: number | null;
  submittedAt: string | null;
}

export interface PeerAnswerView {
  /** Null when the template keeps peers anonymous (the person) . */
  authorName: string | null;
  answers: Record<string, string>;
  rating: number | null;
}

export interface NominationView {
  id: string;
  peerPersonId: string;
  peerName: string;
  status: 'nominated' | 'approved' | 'declined';
  reason: string | null;
  /** For the line and HR only: the peer has submitted. */
  submitted: boolean | null;
}

export interface CalibrationEntry {
  fromRating: number | null;
  toRating: number;
  reason: string;
  byName: string | null;
  at: string;
}

export interface AmendmentView {
  field: string;
  before: unknown;
  after: unknown;
  reason: string;
  byName: string | null;
  at: string;
}

export interface ReviewView {
  reviewId: string;
  cycle: {
    id: string;
    name: string;
    status: CycleStatus;
    stage: CycleStage;
    selfDueOn: string;
    peerDueOn: string;
    managerDueOn: string;
    calibrationDueOn: string;
    plannedReleaseOn: string;
  };
  person: {
    personId: string;
    name: string;
    departmentName: string | null;
    gradeLabel: string | null;
  };
  /** The manager on the cut-off date: the review goes to them. */
  managerName: string | null;
  /** The manager today, when different. */
  currentManagerName: string | null;
  managerChanged: boolean;
  relations: Relation[];
  state: 'active' | 'excluded';
  excludedReason: string | null;
  inclusion: 'population' | 'added';
  template: {
    questions: TemplateQuestion[];
    ratingScale: RatingStep[];
    peersNamed: boolean;
    /** Anonymous answers are shown to the person only when at least this many peers answered. */
    anonymousMin: number;
    peersMin: number;
    peersMax: number;
  };
  self: InputView | null;
  manager: InputView | null;
  managerRating: number | null;
  /** The rating after calibration and amendments; the person sees it only after release. */
  finalRating: number | null;
  finalLabel: string | null;
  calibrations: CalibrationEntry[];
  peerAnswers: PeerAnswerView[];
  /** Peers answered, but too few to keep them anonymous: the person is told so instead of reading them. */
  peersTooFew: boolean;
  nominations: NominationView[];
  amendments: AmendmentView[];
  goals: GoalView[];
  released: boolean;
  releasedAt: string | null;
  acknowledgedAt: string | null;
  acknowledgementNote: string | null;
  can: {
    editSelf: boolean;
    nominate: boolean;
    writeManager: boolean;
    decidePeers: boolean;
    acknowledge: boolean;
    calibrate: boolean;
  };
}

interface Loaded {
  review: PerformanceReviewRow;
  cycle: PerformanceCycleRow;
  template: PerformanceTemplateRow;
}

async function load(s: ScopedSession, reviewId: string, lock = false): Promise<Loaded> {
  const where = and(
    eq(performanceReviews.orgId, s.actor.orgId),
    eq(performanceReviews.id, reviewId),
  );
  const [found] = await s.tx
    .select({ cycleId: performanceReviews.cycleId })
    .from(performanceReviews)
    .where(where);
  if (!found) throw new NotFoundError('errors.performance.reviewNotFound');
  // One lock order everywhere: the cycle, then the review. A writer holds the cycle shared, so it
  // cannot move on (calibration, release) under a submission, and a submission cannot slip in after.
  const byCycle = eq(performanceCycles.id, found.cycleId);
  const [cycle] = lock
    ? await s.tx.select().from(performanceCycles).where(byCycle).for('share')
    : await s.tx.select().from(performanceCycles).where(byCycle);
  const [review] = lock
    ? await s.tx.select().from(performanceReviews).where(where).for('update')
    : await s.tx.select().from(performanceReviews).where(where);
  if (!review) throw new NotFoundError('errors.performance.reviewNotFound');
  const [template] = await s.tx
    .select()
    .from(performanceTemplates)
    .where(eq(performanceTemplates.id, review.templateId));
  return { review, cycle: cycle!, template: template! };
}

/** The viewer's relations to a review. A person reading their own review is only its subject. */
export async function relationsOf(
  s: ScopedSession,
  review: PerformanceReviewRow,
  own: OwnPerson | null,
): Promise<{ relations: Relation[]; lineWrite: boolean }> {
  if (own && own.personId === review.personId) {
    return {
      relations: hasPermission(s.actor, p['performance.review.own']) ? ['subject'] : [],
      lineWrite: false,
    };
  }
  const relations: Relation[] = [];
  // The manager's review and the peer decisions belong to the review's manager alone (on the cut-off
  // date, or the one HR named since). Whoever is above the person in the line now only reads.
  let lineWrite = false;
  if (hasPermission(s.actor, p['performance.review.team'])) {
    lineWrite = own !== null && review.managerPersonId === own.personId;
    if (lineWrite || (await inScope(s, review.personId, p['performance.review.team'])))
      relations.push('line');
  }
  if (
    hasPermission(s.actor, p['performance.review.read']) &&
    (await inScope(s, review.personId, p['performance.review.read']))
  ) {
    relations.push('hr');
  }
  return { relations, lineWrite };
}

const inputView = (row: PerformanceReviewInputRow | undefined): InputView | null =>
  row
    ? {
        kind: row.kind as InputKind,
        status: row.status as 'draft' | 'submitted',
        answers: row.answers,
        rating: row.rating,
        submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
      }
    : null;

const withoutRating = (view: InputView | null, hide: boolean): InputView | null =>
  view && hide ? { ...view, rating: null } : view;

/** A draft shown to anyone but its author says only that it is in progress: no answers, no rating. */
const inProgressOnly = (view: InputView | null, notTheAuthor: boolean): InputView | null =>
  view && notTheAuthor && view.status === 'draft'
    ? { ...view, answers: {}, rating: null, submittedAt: null }
    : view;

/** One review, shaped for what the viewer may read of it. */
export async function getReview(s: ScopedSession, reviewId: string): Promise<ReviewView> {
  const { review, cycle, template } = await load(s, reviewId);
  const own = await ownPersonOrNull(s);
  const { relations, lineWrite } = await relationsOf(s, review, own);
  const released = review.releasedAt !== null;
  const visible: Visible = visibleTo(relations, { released, peersNamed: template.peersNamed });
  if (!visible.any) throw new NotFoundError('errors.performance.reviewNotFound');

  const isSubject = relations.includes('subject');
  const inputs = await s.tx
    .select()
    .from(performanceReviewInputs)
    .where(eq(performanceReviewInputs.reviewId, reviewId))
    .orderBy(asc(performanceReviewInputs.id));
  const selfRow = inputs.find((i) => i.kind === 'self');
  const managerRow = inputs.find((i) => i.kind === 'manager');
  const peerRows = inputs.filter((i) => i.kind === 'peer' && i.status === 'submitted');

  const nominationRows = await s.tx
    .select()
    .from(performancePeerNominations)
    .where(eq(performancePeerNominations.reviewId, reviewId))
    .orderBy(asc(performancePeerNominations.createdAt));
  const calibrationRows = visible.calibration
    ? await s.tx
        .select()
        .from(performanceCalibrations)
        .where(eq(performanceCalibrations.reviewId, reviewId))
        .orderBy(asc(performanceCalibrations.createdAt))
    : [];
  const amendmentRows = await s.tx
    .select()
    .from(performanceAmendments)
    .where(eq(performanceAmendments.reviewId, reviewId))
    .orderBy(asc(performanceAmendments.createdAt));
  const amendmentsSeen = visible.finalRating ? amendmentRows : [];

  const book = await seatBook(s, await orgToday(s));
  const currentManagerId = book.byPerson.get(review.personId)?.managerPersonId ?? null;
  const names = await personNames(s, [
    review.personId,
    review.managerPersonId,
    currentManagerId,
    ...nominationRows.map((n) => n.peerPersonId),
    ...peerRows.map((r) => r.authorPersonId),
  ]);
  const userIds = [
    ...calibrationRows.map((c) => c.byUserId),
    ...amendmentsSeen.map((a) => a.byUserId),
  ];
  const userNames = new Map<string, string>();
  if (userIds.length > 0) {
    const found = await s.tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, userIds)));
    for (const row of found) userNames.set(row.id, row.name);
  }
  const [dept] = review.departmentId
    ? await s.tx
        .select({ name: departments.name })
        .from(departments)
        .where(eq(departments.id, review.departmentId))
    : [];
  const [grade] = review.gradeId
    ? await s.tx.select({ label: grades.label }).from(grades).where(eq(grades.id, review.gradeId))
    : [];

  const ratingAmended = [...amendmentRows].reverse().find((a) => a.field === 'rating');
  const effective =
    typeof ratingAmended?.after === 'number'
      ? ratingAmended.after
      : (review.finalRating ?? review.calibratedRating ?? review.managerRating);

  // The person reads anonymous answers only when enough peers answered; the line and HR always do.
  const showPeers =
    visible.peerInputs &&
    (!isSubject ||
      peerAnswersOpenToPerson(peerRows.length, template.anonymousMin, template.peersNamed));
  const open = cycle.status === 'open';
  const active = review.state === 'active';
  const goals =
    visible.selfInput || visible.managerInput
      ? await goalsOfPerson(s, review.personId, undefined)
      : [];

  return {
    reviewId,
    cycle: {
      id: cycle.id,
      name: cycle.name,
      status: cycle.status as CycleStatus,
      stage: currentStage(cycle, await orgToday(s)),
      selfDueOn: cycle.selfDueOn,
      peerDueOn: cycle.peerDueOn,
      managerDueOn: cycle.managerDueOn,
      calibrationDueOn: cycle.calibrationDueOn,
      plannedReleaseOn: cycle.plannedReleaseOn,
    },
    person: {
      personId: review.personId,
      name: names.get(review.personId) ?? '',
      departmentName: dept?.name ?? null,
      gradeLabel: grade?.label ?? null,
    },
    managerName: review.managerPersonId ? (names.get(review.managerPersonId) ?? null) : null,
    currentManagerName: currentManagerId ? (names.get(currentManagerId) ?? null) : null,
    managerChanged: (currentManagerId ?? null) !== (review.managerPersonId ?? null),
    relations,
    state: review.state as 'active' | 'excluded',
    excludedReason: review.excludedReason,
    inclusion: review.inclusion as 'population' | 'added',
    template: {
      questions: template.questions,
      ratingScale: template.ratingScale,
      peersNamed: template.peersNamed,
      anonymousMin: template.anonymousMin,
      peersMin: template.peersMin,
      peersMax: template.peersMax,
    },
    // A draft is its author's: everyone else learns only that it is in progress.
    self: visible.selfInput ? inProgressOnly(inputView(selfRow), !isSubject) : null,
    // The rating inside the manager's input follows the same rule as the rating beside it: the person
    // reads one rating, the one that stands.
    manager: visible.managerInput
      ? inProgressOnly(
          withoutRating(inputView(managerRow), !visible.managerRating),
          managerRow?.authorPersonId !== own?.personId,
        )
      : null,
    managerRating: visible.managerRating ? review.managerRating : null,
    finalRating: visible.finalRating ? effective : null,
    finalLabel: visible.finalRating ? labelOf(template.ratingScale, effective) : null,
    calibrations: calibrationRows.map((c) => ({
      fromRating: c.fromRating,
      toRating: c.toRating,
      reason: c.reason,
      byName: userNames.get(c.byUserId) ?? null,
      at: c.createdAt.toISOString(),
    })),
    // Named answers in name order; anonymous ones stay in the order of their random ids, which says
    // nothing about who was nominated when.
    peerAnswers: showPeers
      ? peerRows
          .map((r) => ({
            authorName: visible.peerNames ? (names.get(r.authorPersonId) ?? null) : null,
            answers: r.answers,
            rating: r.rating,
          }))
          .sort((a, b) => (a.authorName ?? '').localeCompare(b.authorName ?? ''))
      : [],
    peersTooFew: visible.peerInputs && !showPeers && peerRows.length > 0,
    nominations: nominationRows.map((n) => ({
      id: n.id,
      peerPersonId: n.peerPersonId,
      peerName: names.get(n.peerPersonId) ?? '',
      status: n.status as NominationView['status'],
      reason: n.reason,
      submitted:
        visible.peerNames && !isSubject
          ? peerRows.some((r) => r.authorPersonId === n.peerPersonId)
          : null,
    })),
    amendments: amendmentsSeen.map((a) => ({
      field: a.field,
      before: a.before,
      after: a.after,
      reason: a.reason,
      byName: userNames.get(a.byUserId) ?? null,
      at: a.createdAt.toISOString(),
    })),
    goals,
    released,
    releasedAt: review.releasedAt ? review.releasedAt.toISOString() : null,
    acknowledgedAt: review.acknowledgedAt ? review.acknowledgedAt.toISOString() : null,
    acknowledgementNote: review.acknowledgementNote,
    can: {
      editSelf: isSubject && open && active && review.selfSubmittedAt === null,
      nominate: isSubject && open && active && !released,
      writeManager: lineWrite && open && active && review.managerSubmittedAt === null,
      decidePeers: lineWrite && open && active && !released,
      acknowledge: isSubject && released && review.acknowledgedAt === null,
      calibrate:
        cycle.status === 'calibration' &&
        active &&
        review.managerRating !== null &&
        hasPermission(s.actor, p['performance.calibration.adjust']),
    },
  };
}

/** The viewer's own review in a cycle (the latest cycle that has opened, by default). */
export async function myReview(s: ScopedSession, cycleId?: string): Promise<ReviewView | null> {
  if (!hasPermission(s.actor, p['performance.review.own'])) throw new AccessDeniedError();
  const own = await ownPersonOrNull(s);
  if (!own) return null;
  const rows = await s.tx
    .select({ id: performanceReviews.id })
    .from(performanceReviews)
    .innerJoin(performanceCycles, eq(performanceCycles.id, performanceReviews.cycleId))
    .where(
      and(
        eq(performanceReviews.orgId, s.actor.orgId),
        eq(performanceReviews.personId, own.personId),
        cycleId ? eq(performanceReviews.cycleId, cycleId) : ne(performanceCycles.status, 'draft'),
      ),
    )
    .orderBy(desc(performanceCycles.periodEnd), desc(performanceCycles.createdAt))
    .limit(1);
  const row = rows[0];
  return row ? getReview(s, row.id) : null;
}

/** The cycles in which the viewer has a review (newest first), for a switcher. */
export async function myCycles(
  s: ScopedSession,
): Promise<{ id: string; name: string; status: CycleStatus }[]> {
  const own = await ownPersonOrNull(s);
  if (!own) return [];
  const rows = await s.tx
    .select({
      id: performanceCycles.id,
      name: performanceCycles.name,
      status: performanceCycles.status,
    })
    .from(performanceReviews)
    .innerJoin(performanceCycles, eq(performanceCycles.id, performanceReviews.cycleId))
    .where(
      and(
        eq(performanceReviews.orgId, s.actor.orgId),
        eq(performanceReviews.personId, own.personId),
        ne(performanceCycles.status, 'draft'),
      ),
    )
    .orderBy(desc(performanceCycles.periodEnd));
  return rows.map((r) => ({ id: r.id, name: r.name, status: r.status as CycleStatus }));
}

export interface InputPayload {
  answers: Record<string, string>;
  rating?: number | null | undefined;
}

function checkPayload(
  template: PerformanceTemplateRow,
  section: InputKind,
  payload: InputPayload,
): { answers: Record<string, string>; rating: number | null } {
  const textKeys = new Set(
    template.questions.filter((q) => q.section === section && q.kind === 'text').map((q) => q.key),
  );
  const answers: Record<string, string> = {};
  for (const [key, value] of Object.entries(payload.answers)) {
    if (!textKeys.has(key)) throw new ValidationError('errors.performance.unknownQuestion');
    if (value.length > 4000) throw new ValidationError('errors.performance.answerLength');
    answers[key] = value;
  }
  const rating = payload.rating ?? null;
  if (rating !== null) {
    const hasRating = template.questions.some((q) => q.section === section && q.kind === 'rating');
    if (!hasRating || !isRatingOf(template.ratingScale, rating))
      throw new ValidationError('errors.performance.ratingNotInScale');
  }
  return { answers, rating };
}

async function saveInput(
  s: ScopedSession,
  review: PerformanceReviewRow,
  template: PerformanceTemplateRow,
  kind: InputKind,
  authorPersonId: string,
  payload: InputPayload,
  submit: boolean,
): Promise<InputView> {
  const { answers, rating } = checkPayload(template, kind, payload);
  const [existing] = await s.tx
    .select()
    .from(performanceReviewInputs)
    .where(
      and(
        eq(performanceReviewInputs.reviewId, review.id),
        eq(performanceReviewInputs.kind, kind),
        // A review has one manager input, whoever its manager is now.
        kind === 'manager' ? undefined : eq(performanceReviewInputs.authorPersonId, authorPersonId),
      ),
    );
  if (existing?.status === 'submitted')
    throw new ConflictError('errors.performance.alreadySubmitted');
  if (submit) {
    const missing = missingAnswers(template.questions, kind, answers, rating);
    if (missing.length > 0) throw new ValidationError('errors.performance.answersMissing');
  }
  const now = clockNow();
  const written = {
    // A manager HR named since takes over the draft: it is theirs from their first save.
    authorPersonId,
    answers,
    rating,
    status: submit ? ('submitted' as const) : ('draft' as const),
    submittedAt: submit ? now : null,
  };
  // The review row is locked by every writer, so two saves of one input cannot cross.
  const [row] = existing
    ? await s.tx
        .update(performanceReviewInputs)
        .set({ ...written, updatedAt: now })
        .where(eq(performanceReviewInputs.id, existing.id))
        .returning()
    : await s.tx
        .insert(performanceReviewInputs)
        .values({
          ...written,
          orgId: s.actor.orgId,
          reviewId: review.id,
          cycleId: review.cycleId,
          subjectPersonId: review.personId,
          kind,
        })
        .returning();
  if (submit) {
    await s.audit({
      action: `performance.review.${kind}_submit`,
      entityType: AUDIT.input,
      entityId: row!.id,
      metadata: { reviewId: review.id, kind },
    });
  }
  return inputView(row)!;
}

/** Saves (autosave) or submits the person's own review. */
export async function saveSelfReview(
  s: ScopedSession,
  reviewId: string,
  payload: InputPayload,
  submit: boolean,
): Promise<ReviewView> {
  const { review, cycle, template } = await load(s, reviewId, true);
  const own = await ownPersonOrNull(s);
  if (
    !own ||
    own.personId !== review.personId ||
    !hasPermission(s.actor, p['performance.review.own'])
  )
    throw new NotFoundError('errors.performance.reviewNotFound');
  if (cycle.status !== 'open' || review.state !== 'active')
    throw new ConflictError('errors.performance.notOpen');
  if (review.selfSubmittedAt) throw new ConflictError('errors.performance.alreadySubmitted');
  await saveInput(s, review, template, 'self', own.personId, payload, submit);
  if (submit) {
    await s.tx
      .update(performanceReviews)
      .set({ selfSubmittedAt: clockNow(), updatedBy: s.actor.userId })
      .where(eq(performanceReviews.id, review.id));
  }
  return getReview(s, reviewId);
}

/** Saves or submits the manager's review of a person in their line. The rating stays hidden from the person until release. */
export async function saveManagerReview(
  s: ScopedSession,
  reviewId: string,
  payload: InputPayload,
  submit: boolean,
): Promise<ReviewView> {
  const { review, cycle, template } = await load(s, reviewId, true);
  const own = await ownPersonOrNull(s);
  if (!own) throw new NotFoundError('errors.performance.noPerson');
  if (own.personId === review.personId) throw new AccessDeniedError('errors.performance.ownReview');
  const { relations, lineWrite } = await relationsOf(s, review, own);
  if (!lineWrite) {
    // Someone who may read it learns that it is not theirs to write; anyone else learns nothing.
    if (relations.length > 0) throw new AccessDeniedError('errors.performance.notTheManager');
    throw new NotFoundError('errors.performance.reviewNotFound');
  }
  if (cycle.status !== 'open' || review.state !== 'active')
    throw new ConflictError('errors.performance.notOpen');
  if (review.managerSubmittedAt) throw new ConflictError('errors.performance.alreadySubmitted');
  const view = await saveInput(s, review, template, 'manager', own.personId, payload, submit);
  if (submit) {
    await s.tx
      .update(performanceReviews)
      .set({
        managerSubmittedAt: clockNow(),
        managerRating: view.rating,
        updatedBy: s.actor.userId,
      })
      .where(eq(performanceReviews.id, review.id));
  }
  return getReview(s, reviewId);
}

/** The person nominates a peer; the manager approves. */
export async function nominatePeer(
  s: ScopedSession,
  reviewId: string,
  peerPersonId: string,
): Promise<ReviewView> {
  const { review, cycle, template } = await load(s, reviewId, true);
  const own = await ownPersonOrNull(s);
  if (
    !own ||
    own.personId !== review.personId ||
    !hasPermission(s.actor, p['performance.review.own'])
  )
    throw new NotFoundError('errors.performance.reviewNotFound');
  if (cycle.status !== 'open' || review.state !== 'active')
    throw new ConflictError('errors.performance.notOpen');
  if (peerPersonId === review.personId) throw new ValidationError('errors.performance.ownPeer');
  // The manager writes the manager's review and decides the peers: they are not one of them.
  if (peerPersonId === review.managerPersonId)
    throw new ValidationError('errors.performance.managerAsPeer');
  const [peer] = await s.tx
    .select({ id: people.id, userId: people.userId })
    .from(people)
    .where(
      and(eq(people.orgId, s.actor.orgId), eq(people.id, peerPersonId), eq(people.active, true)),
    );
  if (!peer || !peer.userId) throw new NotFoundError('errors.performance.peerNotFound');
  const existing = await s.tx
    .select()
    .from(performancePeerNominations)
    .where(eq(performancePeerNominations.reviewId, review.id));
  if (existing.some((n) => n.peerPersonId === peerPersonId))
    throw new ConflictError('errors.performance.peerTwice');
  if (existing.filter((n) => n.status !== 'declined').length >= template.peersMax)
    throw new ConflictError('errors.performance.peersMax');
  const [row] = await s.tx
    .insert(performancePeerNominations)
    .values({
      orgId: s.actor.orgId,
      reviewId: review.id,
      cycleId: review.cycleId,
      subjectPersonId: review.personId,
      peerPersonId,
      nominatedBy: s.actor.userId,
    })
    .returning({ id: performancePeerNominations.id });
  await s.audit({
    action: 'performance.peer.nominate',
    entityType: AUDIT.peer,
    entityId: row!.id,
    metadata: { reviewId: review.id },
  });
  if (review.managerPersonId) {
    const login = await userOf(s, review.managerPersonId);
    if (login)
      await notify(s, {
        event: performanceEvents.nominationsToApprove,
        recipients: [login],
        vars: { cycle: cycle.name, person: own.fullName },
        link: { path: `/staff/performance/team/${review.id}` },
      });
  }
  return getReview(s, reviewId);
}

/** A nomination for a change, its cycle and review locked first (the one lock order). */
async function lockNomination(s: ScopedSession, nominationId: string) {
  const where = and(
    eq(performancePeerNominations.orgId, s.actor.orgId),
    eq(performancePeerNominations.id, nominationId),
  );
  const [found] = await s.tx
    .select({ reviewId: performancePeerNominations.reviewId })
    .from(performancePeerNominations)
    .where(where);
  if (!found) throw new NotFoundError('errors.performance.nominationNotFound');
  const loaded = await load(s, found.reviewId, true);
  const [nomination] = await s.tx
    .select()
    .from(performancePeerNominations)
    .where(where)
    .for('update');
  if (!nomination) throw new NotFoundError('errors.performance.nominationNotFound');
  return { nomination, review: loaded.review, cycle: loaded.cycle };
}

/** The person takes back a nomination the manager has not decided. */
export async function withdrawNomination(
  s: ScopedSession,
  nominationId: string,
): Promise<ReviewView> {
  const { nomination, review, cycle } = await lockNomination(s, nominationId);
  const own = await ownPersonOrNull(s);
  if (!own || own.personId !== review.personId)
    throw new NotFoundError('errors.performance.nominationNotFound');
  if (cycle.status !== 'open') throw new ConflictError('errors.performance.notOpen');
  if (nomination.status !== 'nominated')
    throw new ConflictError('errors.performance.nominationDecided');
  await s.tx
    .delete(performancePeerNominations)
    .where(eq(performancePeerNominations.id, nominationId));
  await s.audit({
    action: 'performance.peer.withdraw',
    entityType: AUDIT.peer,
    entityId: nominationId,
    metadata: { reviewId: review.id },
  });
  return getReview(s, review.id);
}

/** The manager approves or declines a nominated peer. */
export async function decidePeer(
  s: ScopedSession,
  nominationId: string,
  decision: 'approved' | 'declined',
  reason: string | null,
): Promise<ReviewView> {
  const { nomination, review, cycle } = await lockNomination(s, nominationId);
  const own = await ownPersonOrNull(s);
  if (!own) throw new NotFoundError('errors.performance.noPerson');
  if (own.personId === review.personId) throw new AccessDeniedError('errors.performance.ownReview');
  const { relations, lineWrite } = await relationsOf(s, review, own);
  if (!lineWrite) {
    if (relations.length > 0) throw new AccessDeniedError('errors.performance.notTheManager');
    throw new NotFoundError('errors.performance.nominationNotFound');
  }
  // Nobody approves their own nomination, even as the review's manager.
  if (nomination.peerPersonId === own.personId)
    throw new AccessDeniedError('errors.performance.ownNomination');
  if (cycle.status !== 'open') throw new ConflictError('errors.performance.notOpen');
  if (nomination.status !== 'nominated')
    throw new ConflictError('errors.performance.nominationDecided');
  const why = reason?.trim() || null;
  if (decision === 'declined' && (!why || why.length < 5))
    throw new ValidationError('errors.performance.reason');
  await s.tx
    .update(performancePeerNominations)
    .set({ status: decision, decidedBy: s.actor.userId, decidedAt: clockNow(), reason: why })
    .where(eq(performancePeerNominations.id, nominationId));
  await s.audit({
    action: `performance.peer.${decision}`,
    entityType: AUDIT.peer,
    entityId: nominationId,
    metadata: { reviewId: review.id },
  });
  const names = await personNames(s, [review.personId]);
  if (decision === 'approved') {
    const login = await userOf(s, nomination.peerPersonId);
    if (login)
      await notify(s, {
        event: performanceEvents.peerAsked,
        recipients: [login],
        vars: { cycle: cycle.name, person: names.get(review.personId) ?? '' },
        link: { path: '/staff/performance/reviews/peers' },
      });
  }
  const [pending] = await s.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(performancePeerNominations)
    .where(
      and(
        eq(performancePeerNominations.reviewId, review.id),
        eq(performancePeerNominations.status, 'nominated'),
      ),
    );
  if ((pending?.n ?? 0) === 0) {
    const subjectLogin = await userOf(s, review.personId);
    if (subjectLogin)
      await notify(s, {
        event: performanceEvents.peerDecided,
        recipients: [subjectLogin],
        vars: { cycle: cycle.name },
        link: { path: '/staff/performance/reviews/mine' },
      });
  }
  return getReview(s, review.id);
}

export interface PeerRequest {
  nominationId: string;
  subjectName: string;
  cycleName: string;
  dueOn: string;
  status: 'todo' | 'draft' | 'submitted';
  questions: TemplateQuestion[];
  ratingScale: RatingStep[];
  /** The template tells the person which peer wrote what once the cycle is released. */
  named: boolean;
  answers: Record<string, string>;
  rating: number | null;
}

/** Peer feedback asked of the viewer: approved nominations in open cycles. Only what the peer needs (who, which questions). */
export async function peerRequests(s: ScopedSession): Promise<PeerRequest[]> {
  if (!hasPermission(s.actor, p['performance.peer.give'])) throw new AccessDeniedError();
  const own = await ownPersonOrNull(s);
  if (!own) return [];
  const rows = await s.tx
    .select({
      nomination: performancePeerNominations,
      cycle: performanceCycles,
      template: performanceTemplates,
    })
    .from(performancePeerNominations)
    .innerJoin(performanceCycles, eq(performanceCycles.id, performancePeerNominations.cycleId))
    .innerJoin(performanceReviews, eq(performanceReviews.id, performancePeerNominations.reviewId))
    .innerJoin(performanceTemplates, eq(performanceTemplates.id, performanceReviews.templateId))
    .where(
      and(
        eq(performancePeerNominations.orgId, s.actor.orgId),
        eq(performancePeerNominations.peerPersonId, own.personId),
        eq(performancePeerNominations.status, 'approved'),
        eq(performanceCycles.status, 'open'),
      ),
    )
    .orderBy(asc(performanceCycles.peerDueOn));
  if (rows.length === 0) return [];
  const inputs = await s.tx
    .select()
    .from(performanceReviewInputs)
    .where(
      and(
        eq(performanceReviewInputs.orgId, s.actor.orgId),
        eq(performanceReviewInputs.kind, 'peer'),
        eq(performanceReviewInputs.authorPersonId, own.personId),
        inArray(
          performanceReviewInputs.reviewId,
          rows.map((r) => r.nomination.reviewId),
        ),
      ),
    );
  const names = await personNames(
    s,
    rows.map((r) => r.nomination.subjectPersonId),
  );
  return rows.map(({ nomination, cycle, template }) => {
    const input = inputs.find((i) => i.reviewId === nomination.reviewId);
    return {
      nominationId: nomination.id,
      subjectName: names.get(nomination.subjectPersonId) ?? '',
      cycleName: cycle.name,
      dueOn: cycle.peerDueOn,
      status: input ? (input.status as 'draft' | 'submitted') : 'todo',
      questions: template.questions.filter((q) => q.section === 'peer'),
      ratingScale: template.ratingScale,
      named: template.peersNamed,
      answers: input?.answers ?? {},
      rating: input?.rating ?? null,
    };
  });
}

/** The peer saves or submits their feedback. */
export async function savePeerFeedback(
  s: ScopedSession,
  nominationId: string,
  payload: InputPayload,
  submit: boolean,
): Promise<PeerRequest> {
  if (!hasPermission(s.actor, p['performance.peer.give'])) throw new AccessDeniedError();
  const own = await ownPersonOrNull(s);
  if (!own) throw new NotFoundError('errors.performance.noPerson');
  const [nomination] = await s.tx
    .select()
    .from(performancePeerNominations)
    .where(
      and(
        eq(performancePeerNominations.orgId, s.actor.orgId),
        eq(performancePeerNominations.id, nominationId),
      ),
    );
  if (!nomination || nomination.peerPersonId !== own.personId || nomination.status !== 'approved')
    throw new NotFoundError('errors.performance.nominationNotFound');
  const { review, cycle, template } = await load(s, nomination.reviewId, true);
  if (cycle.status !== 'open' || review.state !== 'active')
    throw new ConflictError('errors.performance.notOpen');
  await saveInput(s, review, template, 'peer', own.personId, payload, submit);
  const found = (await peerRequests(s)).find((r) => r.nominationId === nominationId);
  if (!found) throw new NotFoundError('errors.performance.nominationNotFound');
  return found;
}

/** The person acknowledges their released review (once). */
export async function acknowledgeReview(
  s: ScopedSession,
  reviewId: string,
  note: string | null,
): Promise<ReviewView> {
  const { review } = await load(s, reviewId, true);
  const own = await ownPersonOrNull(s);
  if (!own || own.personId !== review.personId)
    throw new NotFoundError('errors.performance.reviewNotFound');
  if (!review.releasedAt) throw new ConflictError('errors.performance.notReleased');
  if (review.acknowledgedAt) throw new ConflictError('errors.performance.alreadyAcknowledged');
  const text = note?.trim() || null;
  if (text && text.length > 1000) throw new ValidationError('errors.performance.answerLength');
  await s.tx
    .update(performanceReviews)
    .set({ acknowledgedAt: clockNow(), acknowledgementNote: text, updatedBy: s.actor.userId })
    .where(eq(performanceReviews.id, reviewId));
  await s.audit({
    action: 'performance.review.acknowledge',
    entityType: AUDIT.review,
    entityId: reviewId,
  });
  return getReview(s, reviewId);
}

export interface TeamReviewRow {
  reviewId: string;
  personId: string;
  name: string;
  departmentName: string | null;
  gradeLabel: string | null;
  state: 'active' | 'excluded';
  selfSubmitted: boolean;
  peersApproved: number;
  peersPending: number;
  peersSubmitted: number;
  managerSubmitted: boolean;
  managerRating: number | null;
  released: boolean;
  acknowledged: boolean;
  /** The viewer writes the manager review of this person. */
  mine: boolean;
}

export interface TeamReviews {
  cycle: { id: string; name: string; status: CycleStatus; managerDueOn: string } | null;
  rows: TeamReviewRow[];
}

/** The reviews of people the viewer manages (cut-off manager or in their line now); HR sees everyone in their scope. */
export async function teamReviews(s: ScopedSession, cycleId?: string): Promise<TeamReviews> {
  const canRead = hasPermission(s.actor, p['performance.review.read']);
  const canTeam = hasPermission(s.actor, p['performance.review.team']);
  if (!canRead && !canTeam) throw new AccessDeniedError();
  const own = await ownPersonOrNull(s);
  const [cycle] = await s.tx
    .select()
    .from(performanceCycles)
    .where(
      and(
        eq(performanceCycles.orgId, s.actor.orgId),
        cycleId ? eq(performanceCycles.id, cycleId) : ne(performanceCycles.status, 'draft'),
      ),
    )
    .orderBy(desc(performanceCycles.periodEnd), desc(performanceCycles.createdAt))
    .limit(1);
  if (!cycle) return { cycle: null, rows: [] };
  const condition = await personCondition(
    s,
    canRead ? p['performance.review.read'] : p['performance.review.team'],
  );
  const reach =
    own && canTeam
      ? or(condition, eq(performanceReviews.managerPersonId, own.personId))
      : condition;
  const rows = await s.tx
    .select({ review: performanceReviews, name: people.fullName })
    .from(performanceReviews)
    .innerJoin(people, eq(people.id, performanceReviews.personId))
    .where(
      and(
        eq(performanceReviews.orgId, s.actor.orgId),
        eq(performanceReviews.cycleId, cycle.id),
        // Never your own review, here or anywhere in this list.
        own ? ne(performanceReviews.personId, own.personId) : undefined,
        reach,
      ),
    )
    .orderBy(asc(people.fullName));
  const ids = rows.map((r) => r.review.id);
  const nominations = ids.length
    ? await s.tx
        .select()
        .from(performancePeerNominations)
        .where(inArray(performancePeerNominations.reviewId, ids))
    : [];
  const submitted = ids.length
    ? await s.tx
        .select({
          reviewId: performanceReviewInputs.reviewId,
          author: performanceReviewInputs.authorPersonId,
        })
        .from(performanceReviewInputs)
        .where(
          and(
            inArray(performanceReviewInputs.reviewId, ids),
            eq(performanceReviewInputs.kind, 'peer'),
            eq(performanceReviewInputs.status, 'submitted'),
          ),
        )
    : [];
  const deptRows = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId));
  const gradeRows = await s.tx
    .select({ id: grades.id, label: grades.label })
    .from(grades)
    .where(eq(grades.orgId, s.actor.orgId));
  const dept = new Map(deptRows.map((d) => [d.id, d.name]));
  const grade = new Map(gradeRows.map((g) => [g.id, g.label]));
  return {
    cycle: {
      id: cycle.id,
      name: cycle.name,
      status: cycle.status as CycleStatus,
      managerDueOn: cycle.managerDueOn,
    },
    rows: rows.map(({ review, name }) => {
      const mine = nominations.filter((n) => n.reviewId === review.id);
      return {
        reviewId: review.id,
        personId: review.personId,
        name,
        departmentName: review.departmentId ? (dept.get(review.departmentId) ?? null) : null,
        gradeLabel: review.gradeId ? (grade.get(review.gradeId) ?? null) : null,
        state: review.state as 'active' | 'excluded',
        selfSubmitted: review.selfSubmittedAt !== null,
        peersApproved: mine.filter((n) => n.status === 'approved').length,
        peersPending: mine.filter((n) => n.status === 'nominated').length,
        peersSubmitted: submitted.filter((x) => x.reviewId === review.id).length,
        managerSubmitted: review.managerSubmittedAt !== null,
        managerRating: review.managerRating,
        released: review.releasedAt !== null,
        acknowledged: review.acknowledgedAt !== null,
        mine: own !== null && review.managerPersonId === own.personId,
      };
    }),
  };
}
