import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  addPolicyVersion,
  acknowledgementStatus,
  assignBuddy,
  completeMyTask,
  completePolicyUpload,
  completeTask,
  confirmJoiningReport,
  getJoiningView,
  getProbationRecord,
  getWelcome,
  welcomeIsOpenFor,
  joiningLinksFor,
  joiningReportLink,
  letterLink,
  listAssignableStaff,
  listBuddyOptions,
  listJoiners,
  listLibrary,
  listMyAcknowledgements,
  listMyTasks,
  markDidNotJoin,
  undoMarkDidNotJoin,
  markTaskNotNeeded,
  openAcknowledgement,
  planTemplateInput,
  policyInput,
  policyTracker,
  postponeJoining,
  prepareConversion,
  prepareUndertaking,
  probationTracker,
  readConfiguration,
  reassignTask,
  recordJoiningReport,
  recordProbationReview,
  refreshTasks,
  requestAcknowledgement,
  requestPolicyUpload,
  retireTaskTemplate,
  reviewInput,
  savePlanTemplate,
  savePolicy,
  saveTaskTemplate,
  setArrangements,
  settingsInput,
  signAcknowledgement,
  signJoiningReport,
  taskTemplateInput,
  updateSettings,
  withdrawConversion,
  withdrawProbationReview,
  PROBATION_STATES,
  arrangementsInput,
} from '@solarhr/module-joining';
import { authedProcedure, router } from '../trpc';

/*
 * Joining, policies and probation (WP-18). Every call goes through the module's services, which
 * apply the permission, the scope and the rules; this file only checks the shape of the input.
 * `me.*` are the joiner's own procedures (a candidate before joining, an employee afterwards): they
 * reach only what belongs to the signed-in person. `task.mine` needs no hiring permission: owning a
 * task is the right to see and finish it. Nothing here carries a pay amount.
 */

/** Staff logins only: the candidate side asks the welcome page itself. */
const staffProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'staff') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  }
  return next();
});

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const reason = z.string().trim().min(5).max(300);
const signature = z.strictObject({
  method: z.enum(['typed', 'drawn']),
  typedName: z.string().trim().max(80).nullish(),
  drawnPng: z.string().max(400_000).nullish(),
  consentAccepted: z.literal(true),
});

const me = router({
  welcome: authedProcedure.query(({ ctx }) => ctx.scope((s) => getWelcome(s))),
  /** Whether the staff-side welcome page has anything for the signed-in person: false is an answer, not an error. */
  welcomeOpen: staffProcedure.query(({ ctx }) => ctx.scope((s) => welcomeIsOpenFor(s))),
  completeTask: authedProcedure
    .input(z.object({ taskId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => completeMyTask(s, input.taskId))),
  policies: authedProcedure.query(({ ctx }) => ctx.scope((s) => listMyAcknowledgements(s))),
  openPolicy: authedProcedure
    .input(z.object({ ackId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => openAcknowledgement(s, input.ackId))),
  prepareUndertaking: authedProcedure
    .input(z.object({ ackId: id, disclosure: z.string().trim().max(2000).nullish() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => prepareUndertaking(s, input))),
  signPolicy: authedProcedure
    .input(z.object({ ackId: id, signature }))
    .mutation(({ ctx, input }) => ctx.scope((s) => signAcknowledgement(s, input))),
  signReport: authedProcedure
    .input(z.object({ signature }))
    .mutation(({ ctx, input }) => ctx.scope((s) => signJoiningReport(s, input))),
  reportLink: authedProcedure.mutation(({ ctx }) => ctx.scope((s) => joiningReportLink(s, {}))),
});

const task = router({
  mine: authedProcedure
    .input(z.object({ includeClosed: z.boolean().optional() }).default({}))
    .query(({ ctx, input }) => ctx.scope((s) => listMyTasks(s, input))),
  complete: authedProcedure
    .input(z.object({ taskId: id, note: z.string().trim().max(300).nullish() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => completeTask(s, input.taskId, { note: input.note ?? null })),
    ),
  notNeeded: authedProcedure
    .input(z.object({ taskId: id, reason }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => markTaskNotNeeded(s, input.taskId, { reason: input.reason })),
    ),
  reassign: authedProcedure
    .input(z.object({ taskId: id, userId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => reassignTask(s, input.taskId, { userId: input.userId })),
    ),
  assignable: authedProcedure.query(({ ctx }) => ctx.scope((s) => listAssignableStaff(s))),
  refresh: authedProcedure
    .input(z.object({ joiningId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => refreshTasks(s, input.joiningId))),
});

const report = router({
  record: authedProcedure
    .input(
      z.object({
        joiningId: id,
        reportedDate: date,
        reportedTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        place: z.string().trim().min(2).max(200),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { joiningId, ...rest } = input;
      return ctx.scope((s) => recordJoiningReport(s, joiningId, rest));
    }),
  confirm: authedProcedure
    .input(z.object({ joiningId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => confirmJoiningReport(s, input.joiningId))),
  link: authedProcedure
    .input(z.object({ joiningId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => joiningReportLink(s, { joiningId: input.joiningId })),
    ),
});

const conversion = router({
  prepare: authedProcedure
    .input(
      z.object({ joiningId: id }).extend({
        workEmail: z.string(),
        employmentType: z.enum(['permanent', 'fixed_term']),
        contractEndDate: date.nullish(),
        contribution: z.discriminatedUnion('mode', [
          z.object({ mode: z.literal('later') }),
          z.object({
            mode: z.literal('propose'),
            pfMember: z.boolean(),
            pfRestrictToCeiling: z.boolean(),
            pfEpsMember: z.boolean(),
          }),
        ]),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { joiningId, ...rest } = input;
      return ctx.scope((s) => prepareConversion(s, joiningId, rest));
    }),
  withdraw: authedProcedure
    .input(z.object({ joiningId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => withdrawConversion(s, input.joiningId))),
});

const policy = router({
  tracker: authedProcedure
    .input(
      z
        .object({
          policyId: id.optional(),
          status: z.enum(['unsigned', 'signed']).optional(),
          overdueOnly: z.boolean().optional(),
          search: z.string().trim().max(120).optional(),
        })
        .default({}),
    )
    .query(({ ctx, input }) => ctx.scope((s) => policyTracker(s, input))),
  library: authedProcedure.query(({ ctx }) => ctx.scope((s) => listLibrary(s))),
  save: authedProcedure
    .input(policyInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => savePolicy(s, input))),
  request: authedProcedure
    .input(
      z.object({
        policyVersionId: id,
        personIds: z.array(id).min(1).max(500),
        dueDate: date.nullish(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => requestAcknowledgement(s, input))),
  status: authedProcedure
    .input(z.object({ policyVersionId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => acknowledgementStatus(s, input))),
  requestUpload: authedProcedure
    .input(
      z.object({
        policyId: id,
        fileName: z.string().trim().min(1).max(200),
        sizeBytes: z
          .number()
          .int()
          .min(1)
          .max(50 * 1024 * 1024),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => requestPolicyUpload(s, input))),
  completeUpload: authedProcedure
    .input(
      z.object({
        policyId: id,
        intentId: id,
        summary: z.string().trim().max(400).default(''),
        effectiveFrom: date,
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => completePolicyUpload(s, input))),
  addTemplateVersion: authedProcedure
    .input(
      z.object({
        policyId: id,
        templateKey: z.string().trim().min(2).max(80),
        summary: z.string().trim().max(400).default(''),
        effectiveFrom: date,
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => addPolicyVersion(s, { ...input, documentId: null })),
    ),
});

const probation = router({
  tracker: authedProcedure
    .input(
      z
        .object({
          states: z.array(z.enum(PROBATION_STATES)).max(6).optional(),
          search: z.string().trim().max(120).optional(),
        })
        .default({}),
    )
    .query(({ ctx, input }) => ctx.scope((s) => probationTracker(s, input))),
  record: authedProcedure
    .input(z.object({ employmentId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getProbationRecord(s, input.employmentId))),
  review: authedProcedure
    .input(z.object({ employmentId: id }).extend(reviewInput.shape))
    .mutation(({ ctx, input }) => {
      const { employmentId, ...rest } = input;
      return ctx.scope((s) => recordProbationReview(s, employmentId, rest));
    }),
  withdrawReview: authedProcedure
    .input(z.object({ reviewId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => withdrawProbationReview(s, input.reviewId))),
  letterLink: authedProcedure
    .input(z.object({ letterId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => letterLink(s, input.letterId))),
});

const settings = router({
  get: authedProcedure.query(({ ctx }) => ctx.scope((s) => readConfiguration(s))),
  update: authedProcedure
    .input(settingsInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => updateSettings(s, input))),
  saveTaskTemplate: authedProcedure
    .input(taskTemplateInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => saveTaskTemplate(s, input))),
  retireTaskTemplate: authedProcedure
    .input(z.object({ key: z.string().trim().min(1).max(60), effectiveTo: date }))
    .mutation(({ ctx, input }) => ctx.scope((s) => retireTaskTemplate(s, input))),
  savePlan: authedProcedure
    .input(planTemplateInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => savePlanTemplate(s, input))),
});

export const joining = router({
  me,
  task,
  report,
  conversion,
  policy,
  probation,
  settings,
  list: authedProcedure
    .input(
      z
        .object({
          status: z
            .array(z.enum(['preparing', 'joined', 'did_not_join']))
            .max(3)
            .optional(),
          search: z.string().trim().max(120).optional(),
          overdueOnly: z.boolean().optional(),
        })
        .default({}),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listJoiners(s, input))),
  get: authedProcedure
    .input(z.object({ joiningId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getJoiningView(s, input.joiningId))),
  postpone: authedProcedure
    .input(z.object({ joiningId: id, newDate: date, reason }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        postponeJoining(s, input.joiningId, { newDate: input.newDate, reason: input.reason }),
      ),
    ),
  didNotJoin: authedProcedure
    .input(z.object({ joiningId: id, reason }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => markDidNotJoin(s, input.joiningId, { reason: input.reason })),
    ),
  undoDidNotJoin: authedProcedure
    .input(z.object({ joiningId: id, reason }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => undoMarkDidNotJoin(s, input.joiningId, { reason: input.reason })),
    ),
  arrangements: authedProcedure
    .input(z.object({ joiningId: id }).extend(arrangementsInput.shape))
    .mutation(({ ctx, input }) => {
      const { joiningId, ...rest } = input;
      return ctx.scope((s) => setArrangements(s, joiningId, rest));
    }),
  links: authedProcedure
    .input(z.object({ personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => joiningLinksFor(s, input.personId))),
  buddyOptions: authedProcedure
    .input(z.object({ joiningId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listBuddyOptions(s, input.joiningId))),
  assignBuddy: authedProcedure
    .input(z.object({ joiningId: id, personId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => assignBuddy(s, input.joiningId, { personId: input.personId })),
    ),
});
