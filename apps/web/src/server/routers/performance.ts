import { readFileSync } from 'node:fs';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { hasPermission } from '@solarhr/core';
import {
  FEEDBACK_KINDS,
  GOAL_CONFIDENCE,
  GOAL_LEVELS,
  GOAL_UNITS,
  NOTE_KINDS,
  acknowledgeReview,
  addNote,
  addPerson,
  adjustRating,
  alignmentTree,
  amendReview,
  calibrationView,
  checkIn,
  closeCycle,
  createCycle,
  createGoal,
  createOneOnOne,
  decidePeer,
  deleteTemplate,
  excludePerson,
  feedbackAbout,
  getCycle,
  getGoal,
  getColleague,
  getGoalChange,
  getReview,
  giveFeedback,
  includePerson,
  listCycles,
  listGoals,
  listOneOnOnes,
  myCycles,
  myFeedback,
  myReview,
  nominatePeer,
  openCycle,
  orgToday,
  peerRequests,
  performanceNow,
  performanceWork,
  populationDrift,
  previewPopulation,
  releaseCycle,
  saveManagerReview,
  savePeerFeedback,
  saveSelfReview,
  saveTemplate,
  searchColleagues,
  setPerformanceClockOverride,
  setReviewManager,
  setupOptions,
  startCalibration,
  teamReviews,
  updateCycle,
  updateGoal,
  withdrawNomination,
} from '@solarhr/module-performance';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Goals, review cycles, reviews, calibration, feedback and 1:1 notes (WP-50). Every procedure goes
 * through the module's services, which apply permission, scope and the visibility rules of a review;
 * this file validates the shape of the input. Values that are whole numbers of a goal's measure
 * travel as text (paise for an amount): no float ever. Browser tests may point
 * PERFORMANCE_TEST_CLOCK_FILE at a file holding an instant (ignored in production).
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const whole = z
  .string()
  .regex(/^-?\d{1,15}$/)
  .transform((v) => BigInt(v));
const text = (max: number) => z.string().max(max);

function readTestClock(): Date {
  const file = process.env.PERFORMANCE_TEST_CLOCK_FILE;
  if (file) {
    try {
      const at = new Date(readFileSync(file, 'utf8').trim());
      if (!Number.isNaN(at.getTime())) return at;
    } catch {
      // No fixed time: the real clock applies.
    }
  }
  return new Date();
}
if (process.env.PERFORMANCE_TEST_CLOCK_FILE && process.env.NODE_ENV !== 'production') {
  setPerformanceClockOverride(readTestClock);
}

const anyOf = (...permissions: string[]) =>
  authedProcedure.meta({ permissions }).use(({ ctx, next }) => {
    if (!permissions.some((p) => hasPermission(ctx.actor, p)))
      throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
    return next();
  });

const goalRead = permissionProcedure('performance.goal.read');
const goalWrite = anyOf('performance.goal.manage', 'performance.goal.org.manage');
const cycleRead = permissionProcedure('performance.cycle.read');
const cycleManage = permissionProcedure('performance.cycle.manage');
const cycleRelease = permissionProcedure('performance.cycle.release');
const reviewOwn = permissionProcedure('performance.review.own');
const reviewTeam = permissionProcedure('performance.review.team');
const reviewAny = anyOf(
  'performance.review.own',
  'performance.review.team',
  'performance.review.read',
);
const reviewList = anyOf('performance.review.team', 'performance.review.read');
const peerGive = permissionProcedure('performance.peer.give');
const calibrationRead = permissionProcedure('performance.calibration.read');
const calibrationAdjust = permissionProcedure('performance.calibration.adjust');
const feedbackGive = permissionProcedure('performance.feedback.give');
const feedbackRead = anyOf('performance.feedback.read', 'performance.feedback.give');
const oneOnOne = permissionProcedure('performance.oneonone.manage');
const colleagueSearch = anyOf(
  'performance.review.own',
  'performance.feedback.give',
  'performance.cycle.manage',
);

const goalPatch = z
  .object({
    title: text(200).optional(),
    description: text(2000).nullable().optional(),
    targetValue: whole.optional(),
    startValue: whole.optional(),
    weight: z.number().int().min(1).max(100).optional(),
    dueDate: date.optional(),
    status: z.enum(['active', 'achieved', 'dropped']).optional(),
  })
  .strict();

const goals = router({
  today: goalRead.query(({ ctx }) =>
    ctx.scope(async (s) => ({ today: await orgToday(s, performanceNow()) })),
  ),
  list: goalRead
    .input(
      z.object({
        view: z.enum(['mine', 'team', 'company']),
        cycleId: id.optional(),
        personId: id.optional(),
        departmentId: id.optional(),
      }),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listGoals(s, input))),
  tree: goalRead
    .input(z.object({ cycleId: id.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => alignmentTree(s, input ?? {}))),
  get: goalRead
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getGoal(s, input.id))),
  change: goalRead
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getGoalChange(s, input.id))),
  create: goalWrite
    .input(
      z.object({
        level: z.enum(GOAL_LEVELS),
        title: text(200),
        description: text(2000).nullish(),
        ownerPersonId: id.nullish(),
        departmentId: id.nullish(),
        parentGoalId: id.nullish(),
        cycleId: id.nullish(),
        unit: z.enum(GOAL_UNITS),
        startValue: whole,
        targetValue: whole,
        weight: z.number().int().min(1).max(100),
        dueDate: date,
        reason: text(500).nullish(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => createGoal(s, input))),
  update: goalWrite
    .input(z.object({ id, patch: goalPatch, reason: text(500).nullish() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => updateGoal(s, input.id, input.patch, input.reason ?? null)),
    ),
  checkIn: goalWrite
    .input(
      z.object({
        goalId: id,
        value: whole,
        confidence: z.enum(GOAL_CONFIDENCE),
        note: text(1000).nullish(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        checkIn(s, input.goalId, {
          value: input.value,
          confidence: input.confidence,
          note: input.note,
        }),
      ),
    ),
});

const populationFilter = z.object({
  departmentIds: z.array(id).max(100),
  gradeIds: z.array(id).max(100),
  legalEntityIds: z.array(id).max(50),
});

const cycleInput = z.object({
  name: text(120),
  periodStart: date,
  periodEnd: date,
  cutoffDate: date,
  goalLockDate: date,
  selfDueOn: date,
  peerDueOn: date,
  managerDueOn: date,
  calibrationDueOn: date,
  plannedReleaseOn: date,
  reminderDays: z.number().int().min(0).max(30),
  populationFilter: populationFilter.optional(),
});

const templateInput = z.object({
  id: id.optional(),
  name: text(80),
  gradeIds: z.array(id).max(50),
  questions: z
    .array(
      z.object({
        key: z.string().max(41),
        section: z.enum(['self', 'manager', 'peer']),
        prompt: text(500),
        kind: z.enum(['text', 'rating']),
        required: z.boolean(),
      }),
    )
    .max(40),
  ratingScale: z
    .array(z.object({ value: z.number().int(), label: text(60), description: text(300) }))
    .max(10),
  peersNamed: z.boolean(),
  anonymousMin: z.number().int().min(2).max(10),
  peersMin: z.number().int().min(0).max(10),
  peersMax: z.number().int().min(0).max(10),
});

const cycles = router({
  list: cycleRead.query(({ ctx }) => ctx.scope((s) => listCycles(s))),
  get: cycleRead
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getCycle(s, input.id))),
  options: cycleManage.query(({ ctx }) => ctx.scope((s) => setupOptions(s))),
  preview: cycleManage
    .input(z.object({ cutoffDate: date, filter: populationFilter, cycleId: id.optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => previewPopulation(s, input))),
  drift: cycleManage
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => populationDrift(s, input.id))),
  create: cycleManage
    .input(cycleInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => createCycle(s, input))),
  update: cycleManage
    .input(z.object({ id, cycle: cycleInput }))
    .mutation(({ ctx, input }) => ctx.scope((s) => updateCycle(s, input.id, input.cycle))),
  saveTemplate: cycleManage
    .input(z.object({ cycleId: id, template: templateInput }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveTemplate(s, input.cycleId, input.template))),
  deleteTemplate: cycleManage
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => deleteTemplate(s, input.id))),
  open: cycleManage
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => openCycle(s, input.id))),
  startCalibration: cycleManage
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => startCalibration(s, input.id))),
  close: cycleManage
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => closeCycle(s, input.id))),
  addPerson: cycleManage
    .input(z.object({ cycleId: id, personId: id, reason: text(500) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => addPerson(s, input.cycleId, input.personId, input.reason)),
    ),
  excludePerson: cycleManage
    .input(z.object({ reviewId: id, reason: text(500) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => excludePerson(s, input.reviewId, input.reason))),
  includePerson: cycleManage
    .input(z.object({ reviewId: id, reason: text(500) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => includePerson(s, input.reviewId, input.reason))),
  setManager: cycleManage
    .input(z.object({ reviewId: id, managerPersonId: id, reason: text(500) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => setReviewManager(s, input.reviewId, input.managerPersonId, input.reason)),
    ),
  release: cycleRelease
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => releaseCycle(s, input.id))),
  amend: cycleRelease
    .input(
      z.object({
        reviewId: id,
        field: z.enum(['rating', 'manager_comment']),
        value: z.union([z.number().int(), text(4000)]),
        reason: text(500),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => amendReview(s, input.reviewId, input.field, input.value, input.reason)),
    ),
});

const payload = z.object({
  answers: z.record(z.string().max(60), z.string().max(4000)),
  rating: z.number().int().nullish(),
});

const reviews = router({
  mine: reviewOwn.input(z.object({ cycleId: id.optional() }).optional()).query(({ ctx, input }) =>
    ctx.scope(async (s) => ({
      today: await orgToday(s, performanceNow()),
      cycles: await myCycles(s),
      review: await myReview(s, input?.cycleId),
    })),
  ),
  get: reviewAny
    .input(z.object({ reviewId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getReview(s, input.reviewId))),
  team: reviewList
    .input(z.object({ cycleId: id.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => teamReviews(s, input?.cycleId))),
  saveSelf: reviewOwn
    .input(z.object({ reviewId: id, payload, submit: z.boolean() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => saveSelfReview(s, input.reviewId, input.payload, input.submit)),
    ),
  saveManager: reviewTeam
    .input(z.object({ reviewId: id, payload, submit: z.boolean() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => saveManagerReview(s, input.reviewId, input.payload, input.submit)),
    ),
  nominate: reviewOwn
    .input(z.object({ reviewId: id, peerPersonId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => nominatePeer(s, input.reviewId, input.peerPersonId)),
    ),
  withdraw: reviewOwn
    .input(z.object({ nominationId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => withdrawNomination(s, input.nominationId))),
  decidePeer: reviewTeam
    .input(
      z.object({
        nominationId: id,
        decision: z.enum(['approved', 'declined']),
        reason: text(500).nullish(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => decidePeer(s, input.nominationId, input.decision, input.reason ?? null)),
    ),
  acknowledge: reviewOwn
    .input(z.object({ reviewId: id, note: text(1000).nullish() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => acknowledgeReview(s, input.reviewId, input.note ?? null)),
    ),
  peers: router({
    list: peerGive.query(({ ctx }) => ctx.scope((s) => peerRequests(s))),
    save: peerGive
      .input(z.object({ nominationId: id, payload, submit: z.boolean() }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => savePeerFeedback(s, input.nominationId, input.payload, input.submit)),
      ),
  }),
});

const calibration = router({
  view: calibrationRead
    .input(z.object({ cycleId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => calibrationView(s, input.cycleId))),
  adjust: calibrationAdjust
    .input(z.object({ reviewId: id, rating: z.number().int(), reason: text(500) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => adjustRating(s, input.reviewId, input.rating, input.reason)),
    ),
});

const feedback = router({
  mine: feedbackRead.query(({ ctx }) => ctx.scope((s) => myFeedback(s))),
  about: feedbackRead
    .input(z.object({ personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => feedbackAbout(s, input.personId))),
  give: feedbackGive
    .input(
      z.object({
        toPersonId: id,
        kind: z.enum(FEEDBACK_KINDS),
        body: text(2000),
        shareWithManager: z.boolean(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => giveFeedback(s, input))),
});

const oneOnOnes = router({
  list: oneOnOne
    .input(z.object({ withPersonId: id.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => listOneOnOnes(s, input ?? {}))),
  create: oneOnOne
    .input(z.object({ reportPersonId: id, heldOn: date.optional(), topic: text(200).nullish() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => createOneOnOne(s, input))),
  note: oneOnOne
    .input(z.object({ meetingId: id, kind: z.enum(NOTE_KINDS), body: text(4000) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => addNote(s, input.meetingId, input.kind, input.body)),
    ),
});

const colleagues = router({
  get: anyOf('performance.goal.read', 'performance.review.own', 'performance.feedback.give')
    .input(z.object({ personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getColleague(s, input.personId))),
  search: colleagueSearch
    .input(z.object({ q: text(80), limit: z.number().int().min(1).max(25).optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => searchColleagues(s, input.q, input.limit))),
});

export const performanceRouter = router({
  colleagues,
  goals,
  cycles,
  reviews,
  calibration,
  feedback,
  oneOnOnes,
  /** What the home shows as due from the person (also used by the screens' banners). */
  work: anyOf('performance.review.own', 'performance.goal.read').query(({ ctx }) =>
    ctx.scope((s) => performanceWork(s)),
  ),
});
