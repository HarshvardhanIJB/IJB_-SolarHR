import { z } from 'zod';
import {
  addClaimStep,
  addDependant,
  benefitPermissions as p,
  benefitStaff,
  cardDownload,
  claimInput,
  claimStepInput,
  completeCardUpload,
  completeProofUpload,
  createEndorsement,
  createPolicy,
  declareLifeEvent,
  dependantInput,
  endorsementFile,
  endCoverInput,
  enrolmentInput,
  getEnrolment,
  getPolicy,
  keepCover,
  hrWindowInput,
  lifeEventInput,
  listClaims,
  listEndorsements,
  listEnrolments,
  listEsiReviews,
  listMembers,
  listOutstanding,
  listPolicies,
  myBenefits,
  myClaims,
  openEnrolmentWindows,
  openWindow,
  policyFormOptions,
  policyInput,
  previewEndorsement,
  previewEnrolment,
  proposeEndOfCover,
  proposeWriteOff,
  writeOffInput,
  proofDownload,
  readWindowDays,
  recordClaim,
  requestCardUpload,
  requestProofUpload,
  saveTerms,
  saveWindowDays,
  setMemberNumber,
  setPolicyStatus,
  submitEnrolment,
  termsInput,
  updatePolicy,
  windowDaysInput,
  withdrawEnrolment,
} from '@solarhr/module-benefits';
import { permissionProcedure, router } from '../trpc';

/*
 * Benefits and insurance (WP-45). `mine.*` serves only the signed-in person (`benefits.self.manage`, self
 * scope): no input there names a person. Everything else needs the benefits administrator's
 * permissions; the services check permission and scope again. Amounts travel as text paise.
 */

const id = z.uuid();

/** bigint to text paise, Date to ISO text, all the way down. */
export type Plain<T> = T extends bigint
  ? string
  : T extends Date
    ? string
    : T extends (infer U)[]
      ? Plain<U>[]
      : T extends object
        ? { [K in keyof T]: Plain<T[K]> }
        : T;

export function plain<T>(value: T): Plain<T> {
  if (typeof value === 'bigint') return value.toString() as Plain<T>;
  if (value instanceof Date) return value.toISOString() as Plain<T>;
  if (Array.isArray(value)) return value.map(plain) as Plain<T>;
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)])) as Plain<T>;
  return value as Plain<T>;
}

const upload = z.object({
  fileName: z.string().trim().min(1).max(200),
  mediaType: z.string().max(100),
  sizeBytes: z.number().int().positive(),
});

const own = () => permissionProcedure(p['benefits.self.manage']);
const mineRouter = router({
  /** The home page's own request, so Home's own load is not made heavier. */
  home: own().query(({ ctx }) => ctx.scope((s) => openEnrolmentWindows(s))),
  overview: own().query(({ ctx }) => ctx.scope(async (s) => plain(await myBenefits(s)))),
  claims: own().query(({ ctx }) => ctx.scope(async (s) => plain(await myClaims(s)))),
  enrolment: own()
    .input(z.object({ enrolmentId: id }))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => plain(await getEnrolment(s, input.enrolmentId))),
    ),
  preview: own()
    .input(enrolmentInput)
    .query(({ ctx, input }) => ctx.scope(async (s) => plain(await previewEnrolment(s, input)))),
  submit: own()
    .input(enrolmentInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => submitEnrolment(s, input))),
  withdraw: own()
    .input(z.object({ enrolmentId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => withdrawEnrolment(s, input.enrolmentId))),
  addDependant: own()
    .input(dependantInput.omit({ personId: true }))
    .mutation(({ ctx, input }) => ctx.scope((s) => addDependant(s, input))),
  lifeEvent: own()
    .input(lifeEventInput.omit({ personId: true }))
    .mutation(({ ctx, input }) => ctx.scope((s) => declareLifeEvent(s, input))),
  proofRequest: own()
    .input(upload)
    .mutation(({ ctx, input }) => ctx.scope((s) => requestProofUpload(s, input))),
  proofComplete: own()
    .input(z.object({ intentId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => completeProofUpload(s, input.intentId))),
  proofUrl: own()
    .input(z.object({ documentId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => proofDownload(s, input.documentId))),
  cardUrl: own()
    .input(z.object({ cardId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => cardDownload(s, input.cardId))),
  recordClaim: own()
    .input(claimInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => recordClaim(s, input))),
  claimStep: own()
    .input(claimStepInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => addClaimStep(s, input))),
});

const manage = () => permissionProcedure(p['benefits.enrolment.manage']);
const read = () => permissionProcedure(p['benefits.enrolment.read']);

const staffRouter = router({
  list: manage().query(({ ctx }) => ctx.scope((s) => benefitStaff(s))),
  openWindow: manage()
    .input(hrWindowInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => openWindow(s, input))),
});

const enrolmentsRouter = router({
  list: read()
    .input(z.object({ waiting: z.boolean().optional() }).optional())
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => plain(await listEnrolments(s, { waiting: input?.waiting ?? false }))),
    ),
  get: read()
    .input(z.object({ enrolmentId: id }))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => plain(await getEnrolment(s, input.enrolmentId))),
    ),
  proofUrl: read()
    .input(z.object({ documentId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => proofDownload(s, input.documentId))),
});

/** Members whose ESI answer changed: HR keeps the cover or proposes ending it. */
const reviewsRouter = router({
  list: read().query(({ ctx }) => ctx.scope((s) => listEsiReviews(s))),
  keep: manage()
    .input(z.object({ personId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => keepCover(s, input.personId))),
  endCover: manage()
    .input(endCoverInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeEndOfCover(s, input))),
});

/** Premium a leaver never paid: HR reads it and asks to write it off, a second person approves. */
const leaversRouter = router({
  list: read().query(({ ctx }) => ctx.scope(async (s) => plain(await listOutstanding(s)))),
  writeOff: manage()
    .input(writeOffInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeWriteOff(s, input))),
});

const membersRouter = router({
  list: read()
    .input(z.object({ policyId: id.optional() }).optional())
    .query(({ ctx, input }) =>
      ctx.scope(async (s) =>
        plain(await listMembers(s, input?.policyId ? { policyId: input.policyId } : {})),
      ),
    ),
  setNumber: manage()
    .input(z.object({ memberId: id, memberNumber: z.string().max(40) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => setMemberNumber(s, input.memberId, input.memberNumber)),
    ),
  cardUrl: read()
    .input(z.object({ cardId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => cardDownload(s, input.cardId))),
  cardRequest: manage()
    .input(upload.extend({ policyId: id, memberNumber: z.string().max(40) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestCardUpload(s, input))),
  cardComplete: manage()
    .input(z.object({ intentId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => completeCardUpload(s, input.intentId))),
});

const policiesRouter = router({
  list: permissionProcedure(p['benefits.policy.read']).query(({ ctx }) =>
    ctx.scope(async (s) => plain(await listPolicies(s))),
  ),
  get: permissionProcedure(p['benefits.policy.read'])
    .input(z.object({ policyId: id }))
    .query(({ ctx, input }) => ctx.scope(async (s) => plain(await getPolicy(s, input.policyId)))),
  options: permissionProcedure(p['benefits.policy.manage']).query(({ ctx }) =>
    ctx.scope((s) => policyFormOptions(s)),
  ),
  create: permissionProcedure(p['benefits.policy.manage'])
    .input(policyInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => createPolicy(s, input))),
  update: permissionProcedure(p['benefits.policy.manage'])
    .input(z.object({ policyId: id, policy: policyInput }))
    .mutation(({ ctx, input }) => ctx.scope((s) => updatePolicy(s, input.policyId, input.policy))),
  saveTerms: permissionProcedure(p['benefits.policy.manage'])
    .input(z.object({ policyId: id, terms: termsInput }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveTerms(s, input.policyId, input.terms))),
  setStatus: permissionProcedure(p['benefits.policy.manage'])
    .input(z.object({ policyId: id, status: z.enum(['active', 'closed']) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => setPolicyStatus(s, input.policyId, input.status)),
    ),
  settings: permissionProcedure(p['benefits.policy.read']).query(({ ctx }) =>
    ctx.scope((s) => readWindowDays(s)),
  ),
  saveSettings: permissionProcedure(p['benefits.policy.manage'])
    .input(windowDaysInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => saveWindowDays(s, input))),
});

const exports_ = permissionProcedure(p['benefits.insurer.export']);
const exportsRouter = router({
  list: exports_
    .input(z.object({ policyId: id.optional() }).optional())
    .query(({ ctx, input }) =>
      ctx.scope((s) => listEndorsements(s, input?.policyId ? { policyId: input.policyId } : {})),
    ),
  preview: exports_
    .input(z.object({ policyId: id }))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => plain(await previewEndorsement(s, input.policyId))),
    ),
  create: exports_
    .input(z.object({ policyId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => createEndorsement(s, input.policyId))),
  file: exports_.input(z.object({ endorsementId: id })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const file = await endorsementFile(s, input.endorsementId);
      return { fileName: file.fileName, base64: file.bytes.toString('base64') };
    }),
  ),
});

const claimsRouter = router({
  list: permissionProcedure(p['benefits.claim.read']).query(({ ctx }) =>
    ctx.scope(async (s) => plain(await listClaims(s))),
  ),
  record: permissionProcedure(p['benefits.claim.manage'])
    .input(claimInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => recordClaim(s, input))),
  step: permissionProcedure(p['benefits.claim.manage'])
    .input(claimStepInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => addClaimStep(s, input))),
});

export const benefits = router({
  mine: mineRouter,
  staff: staffRouter,
  enrolments: enrolmentsRouter,
  members: membersRouter,
  reviews: reviewsRouter,
  leavers: leaversRouter,
  policies: policiesRouter,
  exports: exportsRouter,
  claims: claimsRouter,
});
