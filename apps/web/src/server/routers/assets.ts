import { z } from 'zod';
import {
  assetDocumentLink,
  assetDocuments,
  assetFilters,
  assetInput,
  assetKitInput,
  assetTypeInput,
  approveClearance,
  assetRecoveriesFor,
  cancelClearance,
  clearancePersonId,
  clearanceView,
  closeReport,
  completeAssetUpload,
  completeReportPhoto,
  createAsset,
  exportRegister,
  getAsset,
  handoverCandidates,
  handoverDocumentLink,
  handoverInput,
  issueHandover,
  lineInput,
  listAssets,
  listAssetTypes,
  listClearances,
  listHandovers,
  listKits,
  listReports,
  myAssets,
  openClearance,
  outstandingAssets,
  prepareHandover,
  reportInput,
  reportPhotoLink,
  reportPhotos,
  reportProblem,
  requestAcknowledgementAgain,
  requestAssetUpload,
  requestReportPhoto,
  requestWriteOff,
  returnHolding,
  returnInput,
  saveAssetType,
  saveKit,
  setClearanceDate,
  setClearanceLine,
  setRepair,
  signHandover,
  submitClearance,
  updateAsset,
  writeOffAssetId,
  writeOffInput,
  writeOffPreview,
} from '@solarhr/module-assets';
import { and, asc, eq, isNull } from '@solarhr/db/orm';
import { departments, designations, grades, legalEntities, locations } from '@solarhr/db';
import { AccessDeniedError, hasPermission } from '@solarhr/core';
import { authedProcedure, router } from '../trpc';

/*
 * Assets (WP-55, AST-01). The router only moves data: permission, scope, validation, approval and
 * audit are the services'. `mine.*` reach only what belongs to the signed-in person. Amounts travel
 * as digit strings of paise.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const file = z.object({
  fileName: z.string().min(1).max(200),
  mediaType: z.string().max(100),
  sizeBytes: z.number().int().positive(),
});
const signature = z.object({
  method: z.enum(['typed', 'drawn']),
  typedName: z.string().trim().max(80).nullish(),
  drawnPng: z.string().max(400_000).nullish(),
  consentAccepted: z.literal(true),
});

const mine = router({
  get: authedProcedure.query(({ ctx }) => ctx.scope((s) => myAssets(s))),
  sign: authedProcedure.input(z.object({ handoverId: id, signature })).mutation(({ ctx, input }) =>
    ctx.scope((s) =>
      signHandover(s, {
        handoverId: input.handoverId,
        method: input.signature.method,
        typedName: input.signature.typedName ?? null,
        drawnPng: input.signature.drawnPng ?? null,
      }),
    ),
  ),
  report: authedProcedure
    .input(reportInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => reportProblem(s, input))),
  photoRequest: authedProcedure
    .input(file.extend({ reportId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestReportPhoto(s, input.reportId, input))),
  photoComplete: authedProcedure
    .input(z.object({ reportId: id, intentId: id }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => completeReportPhoto(s, input.reportId, input.intentId));
      return { ok: true as const };
    }),
});

export const assetsRouter = router({
  mine,

  /** Choices for the register's forms and filters. */
  options: authedProcedure.query(({ ctx }) =>
    ctx.scope(async (s) => {
      if (!hasPermission(s.actor, 'assets.register.read')) throw new AccessDeniedError();
      const org = s.actor.orgId;
      return {
        departments: await s.tx
          .select({ id: departments.id, name: departments.name })
          .from(departments)
          .where(eq(departments.orgId, org))
          .orderBy(asc(departments.name)),
        locations: await s.tx
          .select({ id: locations.id, name: locations.name })
          .from(locations)
          .where(and(eq(locations.orgId, org), isNull(locations.closedOn)))
          .orderBy(asc(locations.name)),
        entities: await s.tx
          .select({ id: legalEntities.id, name: legalEntities.code })
          .from(legalEntities)
          .where(and(eq(legalEntities.orgId, org), isNull(legalEntities.closedOn)))
          .orderBy(asc(legalEntities.code)),
        designations: await s.tx
          .select({ id: designations.id, name: designations.name })
          .from(designations)
          .where(eq(designations.orgId, org))
          .orderBy(asc(designations.name)),
        grades: await s.tx
          .select({ id: grades.id, name: grades.code })
          .from(grades)
          .where(eq(grades.orgId, org))
          .orderBy(asc(grades.rank)),
        can: {
          manage: hasPermission(s.actor, 'assets.register.manage'),
          catalog: hasPermission(s.actor, 'assets.catalog.manage'),
        },
      };
    }),
  ),

  register: router({
    list: authedProcedure
      .input(assetFilters.optional())
      .query(({ ctx, input }) => ctx.scope((s) => listAssets(s, input ?? {}))),
    get: authedProcedure
      .input(z.object({ assetId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => getAsset(s, input.assetId))),
    create: authedProcedure
      .input(assetInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => createAsset(s, input))),
    update: authedProcedure
      .input(z.object({ assetId: id, values: assetInput }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => updateAsset(s, input.assetId, input.values));
        return { ok: true as const };
      }),
    repair: authedProcedure
      .input(
        z.object({ assetId: id, underRepair: z.boolean(), note: z.string().max(200).nullish() }),
      )
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) =>
          setRepair(s, input.assetId, {
            underRepair: input.underRepair,
            note: input.note ?? null,
          }),
        );
        return { ok: true as const };
      }),
    writeOffAsset: authedProcedure
      .input(z.object({ writeOffId: id }))
      .query(({ ctx, input }) =>
        ctx.scope(async (s) => ({ assetId: await writeOffAssetId(s, input.writeOffId) })),
      ),
    writeOffPreview: authedProcedure
      .input(z.object({ assetId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => writeOffPreview(s, input.assetId))),
    writeOff: authedProcedure
      .input(writeOffInput.extend({ assetId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => requestWriteOff(s, input.assetId, input))),
    export: authedProcedure
      .input(assetFilters.optional())
      .mutation(({ ctx, input }) => ctx.scope((s) => exportRegister(s, input ?? {}))),
    documents: authedProcedure
      .input(z.object({ assetId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => assetDocuments(s, input.assetId))),
    uploadRequest: authedProcedure
      .input(
        file.extend({
          assetId: id,
          typeKey: z.enum(['asset_photo', 'asset_purchase']),
          title: z.string().trim().min(1).max(160),
        }),
      )
      .mutation(({ ctx, input }) => {
        const { assetId, ...rest } = input;
        return ctx.scope((s) => requestAssetUpload(s, assetId, rest));
      }),
    uploadComplete: authedProcedure
      .input(z.object({ assetId: id, intentId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => completeAssetUpload(s, input.assetId, input.intentId)),
      ),
    download: authedProcedure
      .input(z.object({ assetId: id, documentId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope(async (s) => {
          const link = await assetDocumentLink(s, input.assetId, input.documentId);
          return { url: link.url, fileName: link.fileName };
        }),
      ),
  }),

  types: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listAssetTypes(s))),
    save: authedProcedure
      .input(assetTypeInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => saveAssetType(s, input))),
  }),

  kits: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listKits(s))),
    save: authedProcedure
      .input(assetKitInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => saveKit(s, input))),
  }),

  handover: router({
    list: authedProcedure
      .input(z.object({ personId: id.optional(), waiting: z.boolean().optional() }).optional())
      .query(({ ctx, input }) => ctx.scope((s) => listHandovers(s, input ?? {}))),
    people: authedProcedure
      .input(z.object({ q: z.string().max(60) }))
      .query(({ ctx, input }) => ctx.scope((s) => handoverCandidates(s, input.q))),
    prepare: authedProcedure
      .input(z.object({ personId: id, kitId: id.nullish() }))
      .query(({ ctx, input }) => ctx.scope((s) => prepareHandover(s, input))),
    issue: authedProcedure
      .input(handoverInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => issueHandover(s, input))),
    askAgain: authedProcedure
      .input(z.object({ handoverId: id }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => requestAcknowledgementAgain(s, input.handoverId));
        return { ok: true as const };
      }),
    document: authedProcedure
      .input(z.object({ handoverId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => handoverDocumentLink(s, input.handoverId))),
    returnItem: authedProcedure.input(returnInput).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => returnHolding(s, input));
      return { ok: true as const };
    }),
  }),

  reports: router({
    list: authedProcedure
      .input(z.object({ status: z.enum(['open', 'closed']).optional() }).optional())
      .query(({ ctx, input }) => ctx.scope((s) => listReports(s, input ?? {}))),
    close: authedProcedure
      .input(z.object({ reportId: id, resolution: z.string().trim().min(5).max(300) }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => closeReport(s, input.reportId, input.resolution));
        return { ok: true as const };
      }),
    photos: authedProcedure
      .input(z.object({ reportId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => reportPhotos(s, input.reportId))),
    photo: authedProcedure
      .input(z.object({ reportId: id, documentId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope(async (s) => {
          const link = await reportPhotoLink(s, input.reportId, input.documentId);
          return { url: link.url, fileName: link.fileName };
        }),
      ),
  }),

  clearance: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listClearances(s))),
    person: authedProcedure
      .input(z.object({ clearanceId: id }))
      .query(({ ctx, input }) =>
        ctx.scope(async (s) => ({ personId: await clearancePersonId(s, input.clearanceId) })),
      ),
    get: authedProcedure
      .input(z.object({ personId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => clearanceView(s, input.personId))),
    outstanding: authedProcedure
      .input(z.object({ personId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => outstandingAssets(s, input))),
    recoveries: authedProcedure.input(z.object({ personId: id })).query(({ ctx, input }) =>
      ctx.scope(async (s) =>
        (await assetRecoveriesFor(s, input)).map((r) => ({
          ...r,
          amountPaise: r.amountPaise.toString(),
          computedPaise: r.computedPaise.toString(),
        })),
      ),
    ),
    open: authedProcedure
      .input(z.object({ personId: id, clearanceDate: date.optional() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => openClearance(s, input))),
    setDate: authedProcedure
      .input(z.object({ clearanceId: id, clearanceDate: date }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => setClearanceDate(s, input));
        return { ok: true as const };
      }),
    setLine: authedProcedure.input(lineInput).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => setClearanceLine(s, input));
      return { ok: true as const };
    }),
    submit: authedProcedure
      .input(z.object({ clearanceId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => submitClearance(s, input.clearanceId))),
    approve: authedProcedure
      .input(z.object({ clearanceId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => approveClearance(s, input.clearanceId))),
    cancel: authedProcedure
      .input(z.object({ clearanceId: id }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => cancelClearance(s, input.clearanceId));
        return { ok: true as const };
      }),
  }),
});
