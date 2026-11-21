import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  CASE_STATES,
  addWording,
  assistedCompleteUpload,
  assistedPrepareForm,
  assistedRecordPaperForm,
  assistedRequestUpload,
  assistedSave,
  assistedSubmit,
  assistedToFollow,
  assistedUploadType,
  cancelCase,
  caseIdForApplication,
  checklistItemInput,
  completeMyUpload,
  decideItem,
  deskDocumentLink,
  deskFormLink,
  getCaseView,
  getItemDetail,
  getMyAgreement,
  getMyCase,
  getMyDocumentItem,
  getMyDocumentLink,
  getMyFormLink,
  getMySection,
  getMyTaxAmounts,
  insuranceRuleInput,
  listCases,
  markMyToFollow,
  markOriginalSeen,
  prepareMyForm,
  previewCaseForm,
  previewMyForm,
  readConfiguration,
  refreshChecklist,
  reopen,
  requestMyUpload,
  retireChecklistItem,
  revealSealed,
  saveChecklistItem,
  saveInsuranceRule,
  saveMySection,
  saveTaxHead,
  settingsInput,
  signMyForm,
  startCase,
  submitMyItem,
  taxHeadInput,
  updateSettings,
  wordingInput,
} from '@solarhr/module-onboarding';
import { authedProcedure, router } from '../trpc';

/*
 * Onboarding (WP-17). Every call goes through the module's services, which apply the permission, the
 * scope and the rules; this file only checks the shape of the input. `candidate.*` are the candidate's
 * own procedures: the case is found by the signed-in candidate's account, so another person's case is
 * "not found". Calls that carry or return an identity number, a bank account or a tax amount are
 * mutations, so nothing sensitive travels in a URL. A section that is not complete is refused with
 * `errors.onboarding.incomplete`; the list of what is missing comes from the section read.
 */

const id = z.uuid();
const key = z.string().trim().min(1).max(60);
const formKind = z.enum([
  'pf_declaration',
  'pf_nomination',
  'gratuity_nomination',
  'esi_declaration',
]);
const reason = z.string().trim().min(5).max(300);
const upload = z.object({
  fileName: z.string().trim().min(1).max(200),
  mediaType: z.string().trim().min(3).max(100),
  sizeBytes: z
    .number()
    .int()
    .min(1)
    .max(50 * 1024 * 1024),
});
const signature = z.strictObject({
  method: z.enum(['typed', 'drawn']),
  typedName: z.string().trim().max(80).nullish(),
  drawnPng: z.string().max(400_000).nullish(),
  consentAccepted: z.literal(true),
});

const candidateProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'candidate') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  }
  return next();
});

const candidate = router({
  case: candidateProcedure.query(({ ctx }) => getMyCase(ctx.db, ctx.actor)),
  section: candidateProcedure
    .input(z.object({ key }))
    .query(({ ctx, input }) => getMySection(ctx.db, ctx.actor, input.key)),
  /** The tax section with the amounts the candidate declared (a POST: no amount in a URL). */
  taxAmounts: candidateProcedure.mutation(({ ctx }) => getMyTaxAmounts(ctx.db, ctx.actor)),
  save: candidateProcedure
    .input(z.object({ key, data: z.unknown() }))
    .mutation(({ ctx, input }) => saveMySection(ctx.db, ctx.actor, input.key, input.data)),
  submit: candidateProcedure
    .input(z.object({ key }))
    .mutation(({ ctx, input }) => submitMyItem(ctx.db, ctx.actor, input.key)),
  agreement: candidateProcedure
    .input(z.object({ kind: z.enum(['background_verification', 'data_protection', 'aadhaar']) }))
    .query(({ ctx, input }) => getMyAgreement(ctx.db, ctx.actor, input.kind)),
  document: router({
    get: candidateProcedure
      .input(z.object({ key }))
      .query(({ ctx, input }) => getMyDocumentItem(ctx.db, ctx.actor, input.key)),
    requestUpload: candidateProcedure
      .input(z.object({ key }).extend(upload.shape))
      .mutation(({ ctx, input }) => {
        const { key: itemKey, ...file } = input;
        return requestMyUpload(ctx.db, ctx.actor, itemKey, file);
      }),
    completeUpload: candidateProcedure
      .input(z.object({ key, intentId: id }))
      .mutation(({ ctx, input }) => completeMyUpload(ctx.db, ctx.actor, input.key, input.intentId)),
    link: candidateProcedure
      .input(z.object({ key, documentId: id }))
      .mutation(({ ctx, input }) =>
        getMyDocumentLink(ctx.db, ctx.actor, input.key, input.documentId),
      ),
    toFollow: candidateProcedure
      .input(z.object({ key }))
      .mutation(({ ctx, input }) => markMyToFollow(ctx.db, ctx.actor, input.key)),
  }),
  form: router({
    prepare: candidateProcedure
      .input(z.object({ kind: formKind }))
      .mutation(({ ctx, input }) => prepareMyForm(ctx.db, ctx.actor, input.kind)),
    preview: candidateProcedure
      .input(z.object({ kind: formKind }))
      .mutation(({ ctx, input }) => previewMyForm(ctx.db, ctx.actor, input.kind)),
    sign: candidateProcedure
      .input(z.object({ kind: formKind, signature }))
      .mutation(({ ctx, input }) => signMyForm(ctx.db, ctx.actor, input.kind, input.signature)),
    link: candidateProcedure
      .input(z.object({ kind: formKind }))
      .mutation(({ ctx, input }) => getMyFormLink(ctx.db, ctx.actor, input.kind)),
  }),
});

const assisted = router({
  save: authedProcedure
    .input(z.object({ caseId: id, key, data: z.unknown() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => assistedSave(s, input.caseId, input.key, input.data)),
    ),
  submit: authedProcedure
    .input(z.object({ caseId: id, key }))
    .mutation(({ ctx, input }) => ctx.scope((s) => assistedSubmit(s, input.caseId, input.key))),
  uploadType: authedProcedure
    .input(z.object({ caseId: id, key }))
    .query(({ ctx, input }) => ctx.scope((s) => assistedUploadType(s, input.caseId, input.key))),
  requestUpload: authedProcedure
    .input(z.object({ caseId: id, key }).extend(upload.shape))
    .mutation(({ ctx, input }) => {
      const { caseId, key: itemKey, ...file } = input;
      return ctx.scope((s) => assistedRequestUpload(s, caseId, itemKey, file));
    }),
  completeUpload: authedProcedure
    .input(z.object({ caseId: id, key, intentId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => assistedCompleteUpload(s, input.caseId, input.key, input.intentId)),
    ),
  toFollow: authedProcedure
    .input(z.object({ caseId: id, key }))
    .mutation(({ ctx, input }) => ctx.scope((s) => assistedToFollow(s, input.caseId, input.key))),
  prepareForm: authedProcedure
    .input(z.object({ caseId: id, kind: formKind }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => assistedPrepareForm(s, input.caseId, input.kind)),
    ),
  recordPaperForm: authedProcedure
    .input(z.object({ caseId: id, kind: formKind }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => assistedRecordPaperForm(s, input.caseId, input.kind)),
    ),
});

const settings = router({
  get: authedProcedure.query(({ ctx }) => ctx.scope((s) => readConfiguration(s))),
  update: authedProcedure
    .input(settingsInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => updateSettings(s, input))),
  saveChecklistItem: authedProcedure
    .input(checklistItemInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => saveChecklistItem(s, input))),
  retireChecklistItem: authedProcedure
    .input(z.object({ key, effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => retireChecklistItem(s, input))),
  addWording: authedProcedure
    .input(wordingInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => addWording(s, input))),
  saveTaxHead: authedProcedure
    .input(taxHeadInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => saveTaxHead(s, input))),
  saveInsuranceRule: authedProcedure
    .input(insuranceRuleInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => saveInsuranceRule(s, input))),
});

export const onboarding = router({
  candidate,
  assisted,
  settings,
  list: authedProcedure
    .input(
      z
        .object({
          status: z.array(z.enum(CASE_STATES)).max(4).optional(),
          waitingOn: z.enum(['candidate', 'hr', 'nobody']).optional(),
          search: z.string().trim().max(120).optional(),
          overdueOnly: z.boolean().optional(),
        })
        .default({}),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listCases(s, input))),
  case: authedProcedure
    .input(z.object({ caseId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getCaseView(s, input.caseId))),
  item: authedProcedure
    .input(z.object({ caseId: id, key }))
    .query(({ ctx, input }) => ctx.scope((s) => getItemDetail(s, input.caseId, input.key))),
  decide: authedProcedure
    .input(
      z.object({
        caseId: id,
        key,
        decision: z.enum(['accept', 'reject']),
        reason: reason.optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        decideItem(s, input.caseId, input.key, { decision: input.decision, reason: input.reason }),
      ),
    ),
  originalSeen: authedProcedure
    .input(z.object({ caseId: id, key }))
    .mutation(({ ctx, input }) => ctx.scope((s) => markOriginalSeen(s, input.caseId, input.key))),
  reopen: authedProcedure
    .input(
      z.object({
        caseId: id,
        scope: z.enum(['item', 'step', 'case']),
        key: key.optional(),
        reason,
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        reopen(s, input.caseId, {
          scope: input.scope,
          reason: input.reason,
          ...(input.key ? { key: input.key } : {}),
        }),
      ),
    ),
  documentLink: authedProcedure
    .input(z.object({ caseId: id, key, documentId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => deskDocumentLink(s, input.caseId, input.key, input.documentId)),
    ),
  formLink: authedProcedure
    .input(z.object({ caseId: id, kind: formKind }))
    .mutation(({ ctx, input }) => ctx.scope((s) => deskFormLink(s, input.caseId, input.kind))),
  formPreview: authedProcedure
    .input(z.object({ caseId: id, kind: formKind }))
    .mutation(({ ctx, input }) => ctx.scope((s) => previewCaseForm(s, input.caseId, input.kind))),
  reveal: authedProcedure
    .input(z.object({ caseId: id, recordId: id, reason }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        revealSealed(s, input.caseId, { recordId: input.recordId, reason: input.reason }),
      ),
    ),
  forApplication: authedProcedure
    .input(z.object({ applicationId: id }))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => ({ caseId: await caseIdForApplication(s, input.applicationId) })),
    ),
  start: authedProcedure
    .input(z.object({ applicationId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => startCase(s, input.applicationId))),
  refreshChecklist: authedProcedure
    .input(z.object({ caseId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => refreshChecklist(s, input.caseId))),
  cancel: authedProcedure
    .input(z.object({ caseId: id, reason }))
    .mutation(({ ctx, input }) => ctx.scope((s) => cancelCase(s, input.caseId, input.reason))),
});
