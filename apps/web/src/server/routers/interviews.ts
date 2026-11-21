import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  addReference,
  amendSchema,
  amendScorecard,
  cancelAssessment,
  cancelInterview,
  cancelSchema,
  checkSettingSchema,
  completeInterview,
  conflictQuerySchema,
  getAssessmentFileLink,
  getApplicationScreening,
  getBackgroundReportLink,
  getCheckSettings,
  getFeedback,
  getInterview,
  getPanelCandidate,
  getPanelResumeLink,
  listApplicationInterviews,
  listAssessments,
  listBackgroundChecks,
  listDecisions,
  listInterviews,
  listFilterSchema,
  listMyInterviews,
  listMyInterviewsAsCandidate,
  listPanelOptions,
  listQuestionsForApplicant,
  listReferences,
  listRounds,
  listSchedulableApplications,
  listScorecardTemplates,
  listScreeningQuestions,
  markNoShow,
  moveRound,
  previewConflicts,
  proposeSchema,
  proposeDecision,
  recordAssessmentResult,
  recordBackgroundConsent,
  recordReferenceOutcome,
  referenceOutcomeSchema,
  referenceSchema,
  removeReference,
  rescheduleInterview,
  rescheduleSchema,
  resultSchema,
  respondSchema,
  respondToInterview,
  roundSchema,
  saveRound,
  saveScorecardDraft,
  saveScorecardTemplate,
  saveQuestionsSchema,
  saveScreeningQuestions,
  scheduleInterview,
  scheduleSchema,
  scorecardDraftSchema,
  scorecardTemplateSchema,
  sendAssessment,
  sendAssessmentSchema,
  setReferencesRequired,
  setRoundActive,
  setScorecardTemplateActive,
  startBackgroundCheck,
  startCheckSchema,
  submitScorecard,
  updateBackgroundCheck,
  updateCheckSchema,
  withdrawDecision,
  consentMethods,
} from '@solarhr/module-recruitment';
import { orgToday } from '@solarhr/module-recruitment';
import { authedProcedure, router } from '../trpc';

/*
 * Interviews, scorecards, decisions, screening, assessments, references and background checks
 * (WP-15). Every call goes through the module's services, which apply permission, scope and the
 * panel rules; this file only validates the shape of the input. `candidate.*` and
 * `screening.forApplicant` are the candidate-facing procedures.
 */

const id = z.uuid();

const candidateProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'candidate') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  }
  return next();
});

const rounds = router({
  list: authedProcedure
    .input(
      z
        .object({ openingId: id.nullable().default(null), all: z.boolean().optional() })
        .default({ openingId: null }),
    )
    .query(({ ctx, input }) =>
      ctx.scope((s) => listRounds(s, input.openingId, input.all ? { all: true } : {})),
    ),
  save: authedProcedure
    .input(z.object({ id: id.nullable(), round: roundSchema }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveRound(s, input.id, input.round))),
  setActive: authedProcedure
    .input(z.object({ id, active: z.boolean() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => setRoundActive(s, input.id, input.active))),
  move: authedProcedure
    .input(z.object({ id, direction: z.enum(['up', 'down']) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => moveRound(s, input.id, input.direction))),
});

const templates = router({
  list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listScorecardTemplates(s))),
  save: authedProcedure
    .input(z.object({ id: id.nullable(), template: scorecardTemplateSchema }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => saveScorecardTemplate(s, input.id, input.template)),
    ),
  setActive: authedProcedure
    .input(z.object({ id, active: z.boolean() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => setScorecardTemplateActive(s, input.id, input.active)),
    ),
});

const scorecard = router({
  /** The feedback of one application: the viewer's own scorecards and whatever the blind rule lets them read. */
  feedback: authedProcedure
    .input(z.object({ applicationId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getFeedback(s, input.applicationId))),
  saveDraft: authedProcedure
    .input(scorecardDraftSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => saveScorecardDraft(s, input))),
  submit: authedProcedure
    .input(scorecardDraftSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => submitScorecard(s, input))),
  amend: authedProcedure
    .input(amendSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => amendScorecard(s, input))),
});

const decision = router({
  list: authedProcedure
    .input(z.object({ applicationId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listDecisions(s, input.applicationId))),
  propose: authedProcedure
    .input(proposeSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeDecision(s, input))),
  withdraw: authedProcedure
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => withdrawDecision(s, input.id))),
});

const screening = router({
  list: authedProcedure
    .input(z.object({ openingId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listScreeningQuestions(s, input.openingId))),
  save: authedProcedure
    .input(saveQuestionsSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => saveScreeningQuestions(s, input))),
  forApplication: authedProcedure
    .input(z.object({ applicationId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getApplicationScreening(s, input.applicationId))),
  /** What the apply wizard asks (no knock-out criteria). */
  forApplicant: candidateProcedure
    .input(z.object({ slug: z.string().min(1).max(120) }))
    .query(({ ctx, input }) => listQuestionsForApplicant(ctx.db, ctx.actor, input.slug)),
});

const assessments = router({
  list: authedProcedure
    .input(z.object({ applicationId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listAssessments(s, input.applicationId))),
  send: authedProcedure
    .input(sendAssessmentSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => sendAssessment(s, input))),
  recordResult: authedProcedure
    .input(resultSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => recordAssessmentResult(s, input))),
  cancel: authedProcedure
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => cancelAssessment(s, input.id))),
  fileUrl: authedProcedure
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => getAssessmentFileLink(s, input.id))),
});

const checks = router({
  settings: router({
    get: authedProcedure.query(({ ctx }) => ctx.scope((s) => getCheckSettings(s))),
    set: authedProcedure
      .input(checkSettingSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => setReferencesRequired(s, input))),
  }),
  references: router({
    list: authedProcedure
      .input(z.object({ applicationId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => listReferences(s, input.applicationId))),
    add: authedProcedure
      .input(referenceSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => addReference(s, input))),
    outcome: authedProcedure
      .input(referenceOutcomeSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => recordReferenceOutcome(s, input))),
    remove: authedProcedure
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => removeReference(s, input.id))),
  }),
  background: router({
    list: authedProcedure
      .input(z.object({ applicationId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => listBackgroundChecks(s, input.applicationId))),
    consent: authedProcedure
      .input(z.object({ applicationId: id, method: z.enum(consentMethods) }))
      .mutation(({ ctx, input }) => ctx.scope((s) => recordBackgroundConsent(s, input))),
    start: authedProcedure
      .input(startCheckSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => startBackgroundCheck(s, input))),
    update: authedProcedure
      .input(updateCheckSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => updateBackgroundCheck(s, input))),
    reportUrl: authedProcedure
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => getBackgroundReportLink(s, input.id))),
  }),
});

/** For a panel member: the interviews they sit on and the candidate as they may see them. */
const mine = router({
  list: authedProcedure
    .input(
      z
        .object({ when: z.enum(['upcoming', 'past', 'all']).default('upcoming') })
        .default({ when: 'upcoming' }),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listMyInterviews(s, input))),
  candidate: authedProcedure
    .input(z.object({ interviewId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getPanelCandidate(s, input.interviewId))),
  resumeUrl: authedProcedure
    .input(z.object({ interviewId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => getPanelResumeLink(s, input.interviewId))),
});

const candidate = router({
  list: candidateProcedure.query(({ ctx }) => listMyInterviewsAsCandidate(ctx.db, ctx.actor)),
  respond: candidateProcedure
    .input(respondSchema)
    .mutation(({ ctx, input }) => respondToInterview(ctx.db, ctx.actor, input)),
});

export const interviews = router({
  rounds,
  templates,
  scorecard,
  decision,
  screening,
  assessments,
  checks,
  mine,
  candidate,
  /** The organisation's date (its own time zone), from the server: screens never work out "today" themselves. */
  today: authedProcedure.query(({ ctx }) =>
    ctx.scope(async (s) => ({ today: await orgToday(s.tx, s.actor.orgId) })),
  ),
  panelOptions: authedProcedure.query(({ ctx }) => ctx.scope((s) => listPanelOptions(s))),
  schedulable: authedProcedure
    .input(z.object({ search: z.string().trim().max(120).optional() }).default({}))
    .query(({ ctx, input }) => ctx.scope((s) => listSchedulableApplications(s, input))),
  conflicts: authedProcedure
    .input(conflictQuerySchema)
    .query(({ ctx, input }) => ctx.scope((s) => previewConflicts(s, input))),
  list: authedProcedure
    .input(listFilterSchema.default({}))
    .query(({ ctx, input }) => ctx.scope((s) => listInterviews(s, input))),
  get: authedProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getInterview(s, input.id))),
  forApplication: authedProcedure
    .input(z.object({ applicationId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listApplicationInterviews(s, input.applicationId))),
  schedule: authedProcedure
    .input(scheduleSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => scheduleInterview(s, input))),
  reschedule: authedProcedure
    .input(rescheduleSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => rescheduleInterview(s, input))),
  cancel: authedProcedure
    .input(cancelSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => cancelInterview(s, input))),
  noShow: authedProcedure
    .input(z.object({ id, note: z.string().trim().max(300).nullish() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => markNoShow(s, input.id, input.note))),
  complete: authedProcedure
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => completeInterview(s, input.id))),
});
