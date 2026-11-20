import { z } from 'zod';
import { requestDownload } from '@solarhr/core/documents';
import {
  agencySchema,
  applyJobDescription,
  cancelRequisition,
  closeOpening,
  closeRequisition,
  createAgency,
  createJdTemplate,
  createOpening,
  createRequisitionSchema,
  createRequisition,
  createTrackingLink,
  enterApplicationSchema,
  enterApplication,
  getApplication,
  getJdTemplate,
  getOpening,
  getRequisition,
  hireableSeats,
  listStaffChoices,
  startRequisitionFromSeat,
  holdRequisition,
  jdContentSchema,
  jdFromPosition,
  listAgencies,
  listApplications,
  listJdTemplates,
  listOpenings,
  listReferrals,
  listRequisitions,
  listSourceTypes,
  markRequisitionFilled,
  openingPatchSchema,
  publishOpening,
  requisitionStates,
  resumeOf,
  resumeRequisition,
  rewardSchema,
  saveJdVersion,
  setJdTemplateActive,
  setTrackingLinkActive,
  submitRequisition,
  trackingLinkSchema,
  unpublishOpening,
  updateAgency,
  updateOpening,
  updateReferralReward,
  updateRequisition,
  updateRequisitionSchema,
  setSourceTypeActive,
  openingForRequisition,
} from '@solarhr/module-recruitment';
import { authedProcedure, router } from '../trpc';

/*
 * Hiring screens for staff (WP-13): requisitions, openings, the job description library, sources
 * and applications. Every call goes through the module's services, which apply permission and
 * scope; this file only validates input shape.
 */

const id = z.uuid();

const requisitions = router({
  list: authedProcedure
    .input(
      z
        .object({
          states: z.array(z.enum(requisitionStates)).max(8).optional(),
          departmentId: id.optional(),
          mine: z.boolean().optional(),
          awaitingMe: z.boolean().optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listRequisitions(s, input ?? {}))),
  get: authedProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getRequisition(s, input.id))),
  hireableSeats: authedProcedure.query(({ ctx }) => ctx.scope((s) => hireableSeats(s))),
  staffChoices: authedProcedure.query(({ ctx }) => ctx.scope((s) => listStaffChoices(s))),
  /** "Hire for this seat": the seat's open requisition, or a new draft pre-filled from the seat. */
  startFromSeat: authedProcedure
    .input(z.object({ positionId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => startRequisitionFromSeat(s, input.positionId))),
  create: authedProcedure.input(createRequisitionSchema).mutation(async ({ ctx, input }) => {
    const row = await ctx.scope((s) => createRequisition(s, input));
    return { id: row.id, number: row.number };
  }),
  update: authedProcedure
    .input(z.object({ id, patch: updateRequisitionSchema }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => updateRequisition(s, input.id, input.patch));
      return { id: input.id };
    }),
  submit: authedProcedure.input(z.object({ id })).mutation(async ({ ctx, input }) => {
    const row = await ctx.scope((s) => submitRequisition(s, input.id));
    return { id: row.id, state: row.state };
  }),
  cancel: authedProcedure
    .input(z.object({ id, reason: z.string().trim().min(3).max(300) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => cancelRequisition(s, input.id, input.reason));
      return { id: input.id };
    }),
  hold: authedProcedure.input(z.object({ id })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => holdRequisition(s, input.id));
    return { id: input.id };
  }),
  resume: authedProcedure.input(z.object({ id })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => resumeRequisition(s, input.id));
    return { id: input.id };
  }),
  close: authedProcedure
    .input(z.object({ id, reason: z.string().trim().min(3).max(300) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => closeRequisition(s, input.id, input.reason));
      return { id: input.id };
    }),
  markFilled: authedProcedure.input(z.object({ id })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => markRequisitionFilled(s, input.id));
    return { id: input.id };
  }),
});

const openings = router({
  list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listOpenings(s))),
  get: authedProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getOpening(s, input.id))),
  forRequisition: authedProcedure
    .input(z.object({ requisitionId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => openingForRequisition(s, input.requisitionId))),
  create: authedProcedure
    .input(
      z.object({
        requisitionId: id,
        jd: z
          .discriminatedUnion('source', [
            z.object({ source: z.literal('template'), templateVersionId: id }),
            z.object({ source: z.literal('position') }),
            z.object({ source: z.literal('none') }),
          ])
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const row = await ctx.scope((s) => createOpening(s, input));
      return { id: row.id };
    }),
  update: authedProcedure
    .input(z.object({ id, patch: openingPatchSchema }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => updateOpening(s, input.id, input.patch));
      return { id: input.id };
    }),
  applyJobDescription: authedProcedure
    .input(
      z.object({
        id,
        source: z.discriminatedUnion('source', [
          z.object({ source: z.literal('template'), templateVersionId: id }),
          z.object({ source: z.literal('position') }),
        ]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => applyJobDescription(s, input.id, input.source));
      return { id: input.id };
    }),
  publish: authedProcedure.input(z.object({ id })).mutation(async ({ ctx, input }) => {
    const row = await ctx.scope((s) => publishOpening(s, input.id));
    return { id: row.id, slug: row.slug };
  }),
  unpublish: authedProcedure.input(z.object({ id })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => unpublishOpening(s, input.id));
    return { id: input.id };
  }),
  close: authedProcedure
    .input(z.object({ id, reason: z.string().trim().min(3).max(300) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => closeOpening(s, input.id, input.reason));
      return { id: input.id };
    }),
  createLink: authedProcedure
    .input(trackingLinkSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => createTrackingLink(s, input))),
  setLinkActive: authedProcedure
    .input(z.object({ id, active: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => setTrackingLinkActive(s, input.id, input.active));
      return { id: input.id };
    }),
});

const jd = router({
  list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listJdTemplates(s))),
  get: authedProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getJdTemplate(s, input.id))),
  fromPosition: authedProcedure
    .input(z.object({ positionId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => jdFromPosition(s, input.positionId))),
  create: authedProcedure
    .input(
      jdContentSchema.extend({
        name: z.string().trim().min(2).max(120),
        designationId: id.nullish(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => createJdTemplate(s, input))),
  saveVersion: authedProcedure
    .input(
      z.object({
        id,
        content: jdContentSchema.extend({
          name: z.string().trim().min(2).max(120).optional(),
          designationId: id.nullish(),
        }),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveJdVersion(s, input.id, input.content))),
  setActive: authedProcedure
    .input(z.object({ id, active: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => setJdTemplateActive(s, input.id, input.active));
      return { id: input.id };
    }),
});

const sources = router({
  types: authedProcedure.query(({ ctx }) => ctx.scope((s) => listSourceTypes(s))),
  setTypeActive: authedProcedure
    .input(z.object({ id, active: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => setSourceTypeActive(s, input.id, input.active));
      return { id: input.id };
    }),
  agencies: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listAgencies(s))),
    create: authedProcedure
      .input(agencySchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => createAgency(s, input))),
    update: authedProcedure
      .input(z.object({ id, agency: agencySchema }))
      .mutation(({ ctx, input }) => ctx.scope((s) => updateAgency(s, input.id, input.agency))),
  }),
  referrals: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listReferrals(s))),
    updateReward: authedProcedure.input(rewardSchema).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => updateReferralReward(s, input));
      return { applicationId: input.applicationId };
    }),
  }),
});

const applications = router({
  list: authedProcedure
    .input(z.object({ openingId: id.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => listApplications(s, input ?? {}))),
  get: authedProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getApplication(s, input.id))),
  enter: authedProcedure
    .input(enterApplicationSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => enterApplication(s, input))),
  /** A short-lived signed link to the resume (the document store checks scope and permission). */
  resumeUrl: authedProcedure.input(z.object({ id })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const documentId = await resumeOf(s, input.id);
      const link = await requestDownload(s, documentId);
      return link;
    }),
  ),
});

export const hiring = router({ requisitions, openings, jd, sources, applications });
