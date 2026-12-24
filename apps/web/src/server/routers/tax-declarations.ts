import { z } from 'zod';
import {
  compareRegimes,
  completeProofUpload,
  decideProof,
  decisionInput,
  draftInput,
  getDeclarationRecord,
  getMyTax,
  getWindowSettings,
  openProof,
  proofUploadInput,
  proposeWindow,
  reopenInput,
  requestProofUpload,
  requestReopen,
  saveDraft,
  saveJoinerDays,
  submitDeclaration,
  taxHome,
  taxPermissions as p,
  verificationQueue,
  windowInput,
  withdrawProof,
  type DeclarationDataInput,
} from '@solarhr/module-tax-declarations';
import { permissionProcedure, router } from '../trpc';

/*
 * The yearly tax declaration (TAX-01, TAX-02). Every procedure goes through the module's services,
 * which apply permission, ownership and scope again; row-level security does the same in the
 * database. Amounts travel as text paise. A call that carries an amount or a PAN is a mutation, so
 * neither ever sits in an address or a server log.
 */

const id = z.uuid();
const year = z.string().min(1).max(20);

export const taxDeclarationsRouter = router({
  mine: permissionProcedure(p['tax.declaration.own'])
    .input(z.object({ taxYear: year.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => getMyTax(s, input ?? {}))),
  saveDraft: permissionProcedure(p['tax.declaration.own'])
    .input(draftInput)
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        saveDraft(s, {
          taxYear: input.taxYear,
          regime: input.regime,
          data: input.data as DeclarationDataInput,
        }),
      ),
    ),
  submit: permissionProcedure(p['tax.declaration.own'])
    .input(z.object({ taxYear: year }))
    .mutation(({ ctx, input }) => ctx.scope((s) => submitDeclaration(s, input))),
  /** The two regimes and the month-by-month deduction, from the pay engine. */
  compare: permissionProcedure(p['tax.declaration.own'])
    .input(z.object({ taxYear: year, basis: z.enum(['draft', 'submitted']).optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => compareRegimes(s, input))),
  requestUpload: permissionProcedure(p['tax.declaration.own'])
    .input(proofUploadInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => requestProofUpload(s, input))),
  completeUpload: permissionProcedure(p['tax.declaration.own'])
    .input(z.object({ taxYear: year, itemKey: z.string().min(1).max(80), intentId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => completeProofUpload(s, input))),
  withdrawProof: permissionProcedure(p['tax.declaration.own'])
    .input(z.object({ proofId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => withdrawProof(s, input))),
  /** A link to one proof: its owner, or a verifier (checked by the service and the database). */
  openProof: permissionProcedure(p['tax.declaration.own'])
    .input(z.object({ proofId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => openProof(s, input))),
  /** What the home page shows of tax, in a request of its own. */
  home: permissionProcedure(p['tax.declaration.own']).query(({ ctx }) =>
    ctx.scope((s) => taxHome(s)),
  ),

  queue: permissionProcedure(p['tax.declaration.verify'])
    .input(z.object({ taxYear: year.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => verificationQueue(s, input ?? {}))),
  record: permissionProcedure(p['tax.declaration.verify'])
    .input(z.object({ personId: id, taxYear: year.optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => getDeclarationRecord(s, input))),
  decide: permissionProcedure(p['tax.declaration.verify'])
    .input(decisionInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => decideProof(s, input))),
  requestReopen: permissionProcedure(p['tax.regime.reopen'])
    .input(reopenInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => requestReopen(s, input))),

  windows: permissionProcedure(p['tax.window.read']).query(({ ctx }) =>
    ctx.scope((s) => getWindowSettings(s)),
  ),
  proposeWindow: permissionProcedure(p['tax.window.manage'])
    .input(windowInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeWindow(s, input))),
  saveJoinerDays: permissionProcedure(p['tax.window.manage'])
    .input(z.object({ joinerDays: z.number().int().min(0).max(366) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveJoinerDays(s, input.joinerDays))),
});
