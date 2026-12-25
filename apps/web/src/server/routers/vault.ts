import { z } from 'zod';
import { listEntities } from '@solarhr/core';
import { readSignaturePolicy } from '@solarhr/core/esign';
import {
  casesOfPerson,
  checklistItemInput,
  checklistSources,
  downloadExport,
  exportInput,
  fileEvidencePdf,
  fileSignatures,
  findPeople,
  getPersonFile,
  getSignaturePolicy,
  getVaultOverview,
  holdInput,
  listChecklist,
  listExports,
  listHolds,
  openFileDocument,
  placeHold,
  policyInput,
  proposeSignaturePolicy,
  releaseInput,
  removeChecklistItem,
  requestExport,
  requestHoldRelease,
  saveChecklistItem,
} from '@solarhr/module-vault';
import { anyPermissionProcedure, authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * The vault. Every procedure goes through the module's services, which apply the permission, the
 * person's scope and each source module's own rule for opening a file; this file validates input.
 */

const id = z.uuid();
const personDocument = z.object({ personId: id, documentId: id });

const read = permissionProcedure('vault.file.read');
const manageChecklist = permissionProcedure('vault.checklist.manage');
const place = permissionProcedure('vault.hold.place');
const seeHolds = anyPermissionProcedure('vault.hold.place', 'vault.hold.release');
const take = permissionProcedure('vault.export.request');
const seeExports = anyPermissionProcedure('vault.export.request', 'vault.export.approve');

export const vaultRouter = router({
  /** Which ways of signing on screen count: every signing screen asks, candidates included. */
  signatureMethods: authedProcedure.query(({ ctx }) => ctx.scope((s) => readSignaturePolicy(s))),

  overview: read
    .input(z.object({ days: z.number().int().min(7).max(366) }))
    .query(({ ctx, input }) => ctx.scope((s) => getVaultOverview(s, input))),
  people: read
    .input(z.object({ query: z.string().max(80) }))
    .query(({ ctx, input }) => ctx.scope((s) => findPeople(s, input.query))),
  file: read
    .input(z.object({ personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getPersonFile(s, input.personId))),
  /** A short-lived link. A mutation on purpose: it audits and must not be cached. */
  open: read
    .input(personDocument.extend({ reason: z.string().trim().min(3).max(200).optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => openFileDocument(s, input))),
  signatures: read
    .input(personDocument)
    .query(({ ctx, input }) => ctx.scope((s) => fileSignatures(s, input))),
  evidence: read
    .input(personDocument.extend({ index: z.number().int().min(0).max(100) }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const made = await fileEvidencePdf(s, input);
        return { base64: Buffer.from(made.bytes).toString('base64'), fileName: made.fileName };
      }),
    ),

  checklist: router({
    list: anyPermissionProcedure('vault.file.read', 'vault.checklist.manage').query(({ ctx }) =>
      ctx.scope((s) => listChecklist(s)),
    ),
    sources: manageChecklist.query(({ ctx }) => ctx.scope((s) => checklistSources(s))),
    save: manageChecklist
      .input(checklistItemInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => saveChecklistItem(s, input))),
    remove: manageChecklist
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => removeChecklistItem(s, input.id))),
  }),

  holds: router({
    list: seeHolds
      .input(z.object({ includeReleased: z.boolean() }))
      .query(({ ctx, input }) => ctx.scope((s) => listHolds(s, input))),
    cases: place
      .input(z.object({ personId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => casesOfPerson(s, input.personId))),
    place: place
      .input(holdInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => placeHold(s, input))),
    requestRelease: place
      .input(releaseInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => requestHoldRelease(s, input))),
  }),

  exports: router({
    list: seeExports.query(({ ctx }) => ctx.scope((s) => listExports(s))),
    entities: take.query(({ ctx }) =>
      ctx.scope(async (s) =>
        (await listEntities(s)).map((entity) => ({ id: entity.id, name: entity.legalName })),
      ),
    ),
    request: take
      .input(exportInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => requestExport(s, input))),
    download: take
      .input(z.object({ exportId: id, part: z.number().int().min(1).max(100) }))
      .mutation(({ ctx, input }) => ctx.scope((s) => downloadExport(s, input))),
  }),

  policy: router({
    get: anyPermissionProcedure('vault.policy.manage', 'vault.file.read').query(({ ctx }) =>
      ctx.scope((s) => getSignaturePolicy(s)),
    ),
    propose: permissionProcedure('vault.policy.manage')
      .input(policyInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeSignaturePolicy(s, input))),
  }),
});
