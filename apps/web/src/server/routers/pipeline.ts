import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  addNote,
  bulkMove,
  bulkMoveSchema,
  bulkMessageSchema,
  bulkSendMessage,
  bulkTag,
  candidateFilterSchema,
  decideExtractionFields,
  decisionsSchema,
  deletePoolView,
  dismissDuplicate,
  exportApplications,
  getBoard,
  getCandidateRecord,
  getCandidateStatusMap,
  getCandidateTimeline,
  getExtraction,
  getExtractionSettings,
  inviteSchema,
  inviteToApply,
  listCandidates,
  listDuplicates,
  listMentionable,
  listMessageTemplates,
  listMyApplicationStatuses,
  listPipelineTemplates,
  listPoolViews,
  listRejectionReasons,
  listTags,
  mergeCandidates,
  messageTargetSchema,
  moveApplication,
  moveInputSchema,
  noteSchema,
  poolFilterSchema,
  previewMessage,
  reasonSchema,
  requestExtraction,
  savePipelineTemplate,
  savePoolView,
  saveMessageTemplate,
  saveRejectionReason,
  saveTag,
  searchPool,
  sendMessage,
  setCandidateStatusMap,
  setCandidateTags,
  setMessageTemplateActive,
  setPipelineTemplateActive,
  setRejectionReasonActive,
  setTagActive,
  settingsPatchSchema,
  statusMapSchema,
  tagSchema,
  templateInputSchema,
  templateSchema,
  updateCandidateProfile,
  updateRecruitmentSettings,
  viewSchema,
  withdrawConsent,
} from '@solarhr/module-recruitment';
import { authedProcedure, router } from '../trpc';

/*
 * The hiring pipeline, candidates, resume extraction, messages and talent pool (WP-14). Every call
 * goes through the module's services, which apply permission and scope; this file only validates
 * the shape of the input. `mine` is the one candidate-facing procedure.
 */

const id = z.uuid();

const candidateProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'candidate') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  }
  return next();
});

const board = router({
  get: authedProcedure
    .input(
      z.object({
        openingId: id,
        search: z.string().trim().max(120).optional(),
        knockout: z.boolean().optional(),
      }),
    )
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        getBoard(s, input.openingId, { search: input.search, knockout: input.knockout }),
      ),
    ),
  move: authedProcedure
    .input(moveInputSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => moveApplication(s, input))),
});

const bulk = router({
  move: authedProcedure
    .input(bulkMoveSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => bulkMove(s, input))),
  tag: authedProcedure
    .input(
      z.object({
        applicationIds: z.array(id).min(1).max(200),
        add: z.array(id).max(10).optional(),
        remove: z.array(id).max(10).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => bulkTag(s, input))),
  message: authedProcedure
    .input(bulkMessageSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => bulkSendMessage(s, input))),
  /** The workbook goes back as base64 (as in the import and export procedures of the kit). */
  export: authedProcedure
    .input(
      z
        .object({ applicationIds: z.array(id).max(500).optional(), openingId: id.optional() })
        .default({}),
    )
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.scope((s) =>
        exportApplications(s, {
          ...(input.applicationIds ? { applicationIds: input.applicationIds } : {}),
          ...(input.openingId ? { openingId: input.openingId } : {}),
        }),
      );
      return {
        fileName: 'applications.xlsx',
        base64: result.bytes.toString('base64'),
        rows: result.rows,
        revealed: result.revealed,
      };
    }),
});

const settings = router({
  templates: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listPipelineTemplates(s))),
    save: authedProcedure
      .input(z.object({ id: id.nullable(), template: templateSchema }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => savePipelineTemplate(s, input.id, input.template)),
      ),
    setActive: authedProcedure
      .input(z.object({ id, active: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => setPipelineTemplateActive(s, input.id, input.active));
        return { id: input.id };
      }),
  }),
  reasons: router({
    list: authedProcedure
      .input(z.object({ all: z.boolean().optional() }).optional())
      .query(({ ctx, input }) => ctx.scope((s) => listRejectionReasons(s, input ?? {}))),
    save: authedProcedure
      .input(z.object({ id: id.nullable(), reason: reasonSchema }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => saveRejectionReason(s, input.id, input.reason)),
      ),
    setActive: authedProcedure
      .input(z.object({ id, active: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => setRejectionReasonActive(s, input.id, input.active));
        return { id: input.id };
      }),
  }),
  tags: router({
    list: authedProcedure
      .input(z.object({ all: z.boolean().optional() }).optional())
      .query(({ ctx, input }) => ctx.scope((s) => listTags(s, input ?? {}))),
    save: authedProcedure
      .input(z.object({ id: id.nullable(), tag: tagSchema }))
      .mutation(({ ctx, input }) => ctx.scope((s) => saveTag(s, input.id, input.tag))),
    setActive: authedProcedure
      .input(z.object({ id, active: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => setTagActive(s, input.id, input.active));
        return { id: input.id };
      }),
  }),
  statusMap: router({
    get: authedProcedure.query(({ ctx }) => ctx.scope((s) => getCandidateStatusMap(s))),
    set: authedProcedure.input(statusMapSchema).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => setCandidateStatusMap(s, input));
      return { ok: true as const };
    }),
  }),
  messageTemplates: router({
    list: authedProcedure
      .input(
        z
          .object({ all: z.boolean().optional(), purpose: z.string().max(30).optional() })
          .optional(),
      )
      .query(({ ctx, input }) => ctx.scope((s) => listMessageTemplates(s, input ?? {}))),
    save: authedProcedure
      .input(z.object({ id: id.nullable(), template: templateInputSchema }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => saveMessageTemplate(s, input.id, input.template)),
      ),
    setActive: authedProcedure
      .input(z.object({ id, active: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => setMessageTemplateActive(s, input.id, input.active));
        return { id: input.id };
      }),
  }),
  organisation: router({
    get: authedProcedure.query(({ ctx }) => ctx.scope((s) => getExtractionSettings(s))),
    update: authedProcedure
      .input(settingsPatchSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => updateRecruitmentSettings(s, input))),
  }),
});

const candidates = router({
  list: authedProcedure
    .input(candidateFilterSchema.optional())
    .query(({ ctx, input }) => ctx.scope((s) => listCandidates(s, input ?? {}))),
  get: authedProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getCandidateRecord(s, input.id))),
  timeline: authedProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getCandidateTimeline(s, input.id))),
  mentionable: authedProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => listMentionable(s, input.id))),
  addNote: authedProcedure
    .input(noteSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => addNote(s, input))),
  setTags: authedProcedure
    .input(z.object({ id, tagIds: z.array(id).max(20) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => setCandidateTags(s, input.id, input.tagIds));
      return { id: input.id };
    }),
  updateProfile: authedProcedure
    .input(z.object({ id, patch: z.record(z.string(), z.unknown()) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => updateCandidateProfile(s, input.id, input.patch));
      return { id: input.id };
    }),
  withdrawConsent: authedProcedure
    .input(z.object({ id, note: z.string().trim().max(300).optional() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => withdrawConsent(s, input.id, input.note));
      return { id: input.id };
    }),
  duplicates: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listDuplicates(s))),
    merge: authedProcedure
      .input(z.object({ intoId: id, fromId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => mergeCandidates(s, input))),
    dismiss: authedProcedure.input(z.object({ id })).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => dismissDuplicate(s, input.id));
      return { id: input.id };
    }),
  }),
});

const extraction = router({
  get: authedProcedure
    .input(z.object({ applicationId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getExtraction(s, input.applicationId))),
  request: authedProcedure
    .input(z.object({ applicationId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestExtraction(s, input.applicationId))),
  decide: authedProcedure
    .input(decisionsSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => decideExtractionFields(s, input))),
});

const messages = router({
  preview: authedProcedure
    .input(messageTargetSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => previewMessage(s, input))),
  send: authedProcedure
    .input(messageTargetSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => sendMessage(s, input))),
});

const pool = router({
  search: authedProcedure
    .input(poolFilterSchema.optional())
    .query(({ ctx, input }) => ctx.scope((s) => searchPool(s, input ?? {}))),
  views: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listPoolViews(s))),
    save: authedProcedure
      .input(viewSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => savePoolView(s, input))),
    delete: authedProcedure.input(z.object({ id })).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => deletePoolView(s, input.id));
      return { id: input.id };
    }),
  }),
  invite: authedProcedure
    .input(inviteSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => inviteToApply(s, input))),
});

export const pipeline = router({
  board,
  bulk,
  settings,
  candidates,
  extraction,
  messages,
  pool,
  /** The signed-in candidate's own applications with a friendly status (no notes, no reasons). */
  mine: candidateProcedure.query(({ ctx }) => listMyApplicationStatuses(ctx.db, ctx.actor)),
});
