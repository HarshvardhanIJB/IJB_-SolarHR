import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  completeCaseKitScan,
  completeMyKitScan,
  exportKit,
  getCaseKit,
  getCaseKitFile,
  getCaseSignedForm,
  getMyKit,
  getMyKitFile,
  getMyKitPart,
  getMyPartFile,
  getMySignedForm,
  importKit,
  listMyKitParts,
  listWitnessChoices,
  prepareCaseSignature,
  prepareMyPartSignature,
  prepareMySignature,
  previewCaseKit,
  previewMyKit,
  printCaseKit,
  printMyKit,
  readKitConfiguration,
  reorderKitForms,
  requestCaseKitScan,
  requestMyKitScan,
  retireKitForm,
  saveCaseKitAnswers,
  saveKitCover,
  saveKitForm,
  saveMyKitAnswers,
  saveMyKitPart,
  setCaseChecklistRow,
  setCaseWitness,
  signCaseKit,
  signMyKit,
  verifyCaseForm,
} from '@solarhr/module-onboarding';
import { clearanceView, listClearances, outstandingAssets } from '@solarhr/module-assets';
import { registerHandoverSource } from '@solarhr/module-joining';
import { anyPermissionProcedure, authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * The company's own joining kit. Every call goes through the module's services, which decide the
 * permission, the scope and whose case it is; this file checks the shape of the input. `candidate.*`
 * are the joiner's own (their case is found by their account). `parts.*` are for the other signers:
 * a manager, a witness, finance, safety and IT, each reaching only their part (and each holding the right
 * to sign one, which every staff role has for a part that names them). Answers travel in
 * mutations, so nothing personal is put in a URL.
 */

// The handover form reads what the assets module says the person holds.
registerHandoverSource({
  outstanding: outstandingAssets,
  clearance: clearanceView,
  leaving: listClearances,
});

const id = z.uuid();
const code = z.string().trim().min(1).max(30);
const formOrAll = code.nullable();
const slot = z.string().trim().min(1).max(40);
const party = z.enum(['hr', 'manager', 'finance', 'safety', 'it', 'witness']);
const answers = z
  .record(z.string().max(460), z.string().max(2000).nullable())
  .refine((values) => Object.keys(values).length <= 300);
const file = z.strictObject({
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

const READ = 'onboarding.case.read';
const MANAGE = 'onboarding.case.manage';
const DOCUMENTS = 'onboarding.document.read';
const VERIFY = 'onboarding.item.verify';
const SETTINGS = 'onboarding.settings.manage';

const candidateProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'candidate') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  }
  return next();
});

const candidate = router({
  get: candidateProcedure.query(({ ctx }) => getMyKit(ctx.db, ctx.actor)),
  save: candidateProcedure
    .input(z.object({ values: answers }))
    .mutation(({ ctx, input }) => saveMyKitAnswers(ctx.db, ctx.actor, input.values)),
  preview: candidateProcedure
    .input(z.object({ code: formOrAll }))
    .mutation(({ ctx, input }) => previewMyKit(ctx.db, ctx.actor, input.code)),
  print: candidateProcedure
    .input(z.object({ code: formOrAll }))
    .mutation(({ ctx, input }) => printMyKit(ctx.db, ctx.actor, input.code)),
  file: candidateProcedure
    .input(z.object({ renderId: id }))
    .mutation(({ ctx, input }) => getMyKitFile(ctx.db, ctx.actor, input.renderId)),
  signedForm: candidateProcedure
    .input(z.object({ code }))
    .mutation(({ ctx, input }) => getMySignedForm(ctx.db, ctx.actor, input.code)),
  prepare: candidateProcedure
    .input(z.object({ code, slot }))
    .mutation(({ ctx, input }) => prepareMySignature(ctx.db, ctx.actor, input.code, input.slot)),
  sign: candidateProcedure
    .input(z.object({ renderId: id, signature }))
    .mutation(({ ctx, input }) => signMyKit(ctx.db, ctx.actor, input.renderId, input.signature)),
  requestScan: candidateProcedure
    .input(z.object({ code, file }))
    .mutation(({ ctx, input }) => requestMyKitScan(ctx.db, ctx.actor, input.code, input.file)),
  completeScan: candidateProcedure
    .input(z.object({ code, intentId: id }))
    .mutation(({ ctx, input }) => completeMyKitScan(ctx.db, ctx.actor, input.code, input.intentId)),
});

/** HR's side of one case. */
const desk = router({
  get: permissionProcedure(READ)
    .input(z.object({ caseId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getCaseKit(s, input.caseId))),
  preview: permissionProcedure(READ)
    .input(z.object({ caseId: id, code: formOrAll }))
    .mutation(({ ctx, input }) => ctx.scope((s) => previewCaseKit(s, input.caseId, input.code))),
  print: permissionProcedure(DOCUMENTS)
    .input(z.object({ caseId: id, code: formOrAll }))
    .mutation(({ ctx, input }) => ctx.scope((s) => printCaseKit(s, input.caseId, input.code))),
  file: permissionProcedure(DOCUMENTS)
    .input(z.object({ caseId: id, renderId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => getCaseKitFile(s, input.caseId, input.renderId)),
    ),
  signedForm: permissionProcedure(DOCUMENTS)
    .input(z.object({ caseId: id, code }))
    .mutation(({ ctx, input }) => ctx.scope((s) => getCaseSignedForm(s, input.caseId, input.code))),
  save: permissionProcedure(MANAGE)
    .input(z.object({ caseId: id, values: answers }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => saveCaseKitAnswers(s, input.caseId, input.values)),
    ),
  prepare: permissionProcedure(MANAGE)
    .input(z.object({ caseId: id, code, slot }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => prepareCaseSignature(s, input.caseId, input.code, input.slot)),
    ),
  requestScan: permissionProcedure(MANAGE)
    .input(z.object({ caseId: id, code, file }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => requestCaseKitScan(s, input.caseId, input.code, input.file)),
    ),
  completeScan: permissionProcedure(MANAGE)
    .input(z.object({ caseId: id, code, intentId: id, slot: z.string().max(40).optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        completeCaseKitScan(s, input.caseId, input.code, input.intentId, {}, input.slot),
      ),
    ),
  verify: permissionProcedure(VERIFY)
    .input(z.object({ caseId: id, code, on: z.boolean(), seen: z.string().max(64).optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => verifyCaseForm(s, input.caseId, input.code, input.on, input.seen)),
    ),
  checklist: anyPermissionProcedure(MANAGE, VERIFY)
    .input(
      z.object({
        caseId: id,
        code,
        row: slot,
        remarks: z.string().trim().max(300).nullable(),
        due: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable(),
        submitted: z.boolean().optional(),
        verified: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        setCaseChecklistRow(s, input.caseId, input.code, input.row, {
          remarks: input.remarks,
          due: input.due,
          submitted: input.submitted,
          verified: input.verified,
        }),
      ),
    ),
  witness: permissionProcedure(MANAGE)
    .input(z.object({ caseId: id, code, slot, userId: id.nullable() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => setCaseWitness(s, input.caseId, input.code, input.slot, input.userId)),
    ),
  witnessChoices: permissionProcedure(MANAGE).query(({ ctx }) =>
    ctx.scope((s) => listWitnessChoices(s)),
  ),
});

/** The company's forms themselves. */
const forms = router({
  get: permissionProcedure(SETTINGS).query(({ ctx }) => ctx.scope((s) => readKitConfiguration(s))),
  saveCover: permissionProcedure(SETTINGS)
    .input(z.object({ kit: z.unknown() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveKitCover(s, input.kit))),
  saveForm: permissionProcedure(SETTINGS)
    .input(z.object({ originalCode: code.optional(), form: z.unknown() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveKitForm(s, input))),
  retire: permissionProcedure(SETTINGS)
    .input(z.object({ code }))
    .mutation(({ ctx, input }) => ctx.scope((s) => retireKitForm(s, input.code))),
  reorder: permissionProcedure(SETTINGS)
    .input(z.object({ codes: z.array(code).max(40) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => reorderKitForms(s, input.codes))),
  import: permissionProcedure(SETTINGS)
    .input(z.object({ file: z.unknown() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => importKit(s, input.file))),
  export: permissionProcedure(SETTINGS).query(({ ctx }) => ctx.scope((s) => exportKit(s))),
});

/** Any of the rights to sign a part; which part is the caller's is decided by the service. */
const signerProcedure = anyPermissionProcedure(
  'onboarding.kit.sign_named',
  'onboarding.kit.sign_finance',
  'onboarding.kit.sign_safety',
  'onboarding.kit.sign_it',
);

const parts = router({
  mine: signerProcedure.query(({ ctx }) => ctx.scope((s) => listMyKitParts(s))),
  get: signerProcedure
    .input(z.object({ caseId: id, code, party }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => getMyKitPart(s, input.caseId, input.code, input.party)),
    ),
  save: signerProcedure
    .input(z.object({ caseId: id, code, party, values: answers }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => saveMyKitPart(s, input.caseId, input.code, input.party, input.values)),
    ),
  prepare: signerProcedure
    .input(z.object({ caseId: id, code, party, slot }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        prepareMyPartSignature(s, input.caseId, input.code, input.party, input.slot),
      ),
    ),
  sign: signerProcedure
    .input(z.object({ caseId: id, renderId: id, signature }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => signCaseKit(s, input.caseId, input.renderId, input.signature)),
    ),
  file: signerProcedure
    .input(z.object({ caseId: id, renderId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => getMyPartFile(s, input.caseId, input.renderId))),
});

export const joiningKit = router({ candidate, desk, forms, parts });
