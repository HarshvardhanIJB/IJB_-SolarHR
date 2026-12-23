import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { listPermissions } from '@solarhr/core';
import {
  completeUpload,
  confirmPurge,
  deleteDocument,
  getDocument,
  listDocumentTypes,
  listDocuments,
  listPurgeDue,
  recordConsent,
  removeDocumentType,
  requestCorrection,
  requestDownload,
  requestOwnedUpload,
  resolveDocumentOwner,
  resolveCorrection,
  upsertDocumentType,
} from '@solarhr/core/documents';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Document store (CORE-08). Procedures return signed, short-lived URLs and metadata; storage keys
 * never leave the server. Permission and scope are decided by the service on every call, so a
 * missing permission or an out-of-scope record is refused there (and tested there).
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/*
 * What a client may say about a new document: its type, its owner record and its descriptive
 * fields. Legal entity, department and the person it is about come from the owner registry on the
 * server (`registerDocumentOwner`), so a client cannot file a document under a scope it chooses.
 */
const target = {
  typeKey: z.string().min(1).max(60),
  documentId: id.optional(),
  ownerEntityType: z.string().min(1).max(80),
  ownerEntityId: id,
  title: z.string().trim().min(1).max(200),
  fileName: z.string().trim().min(1).max(200),
  expiresOn: date.nullish(),
};

const typeInput = z.object({
  key: z.string().min(1).max(60),
  name: z.string().trim().min(1).max(120),
  allowedMediaTypes: z.array(z.string().max(120)).min(1).max(20),
  maxSizeBytes: z
    .number()
    .int()
    .positive()
    .max(100 * 1024 * 1024),
  expires: z.boolean().optional(),
  reminderLeadDays: z.array(z.number().int().positive().max(3650)).max(10).optional(),
  retentionDays: z.number().int().positive().max(36500).nullish(),
  sensitive: z.boolean().optional(),
  readPermission: z.string().max(120).nullish(),
  consentRequired: z.boolean().optional(),
  consentPurpose: z.string().max(300).nullish(),
  consentTextVersion: z.string().max(40).nullish(),
  active: z.boolean().optional(),
});

export const documents = router({
  types: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listDocumentTypes(s))),
    upsert: authedProcedure
      .input(typeInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => upsertDocumentType(s, input))),
    /** Removes a type nothing was ever filed under; a type in use is refused (stop offering it instead). */
    remove: authedProcedure
      .input(z.object({ key: z.string().min(1).max(60) }))
      .mutation(({ ctx, input }) => ctx.scope((s) => removeDocumentType(s, input.key))),
    /** Permissions a type may require on top of the base read, for the type form. */
    readPermissions: permissionProcedure('documents.type.manage').query(() =>
      listPermissions().filter(
        (permission) => permission.key.endsWith('.read') || permission.key.endsWith('.reveal'),
      ),
    ),
  }),

  list: authedProcedure
    .input(
      z
        .object({
          ownerEntityType: z.string().max(80).optional(),
          ownerEntityId: id.optional(),
          subjectUserId: id.optional(),
          typeKey: z.string().max(60).optional(),
          includeDeleted: z.boolean().optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listDocuments(s, input ?? {}))),

  get: authedProcedure
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => getDocument(s, input.id))),

  upload: router({
    /** Step 1: checks, then a signed PUT URL. The client must send the returned headers unchanged. */
    request: authedProcedure
      .input(
        z.object({
          ...target,
          mediaType: z.string().max(120),
          sizeBytes: z.number().int().positive(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => requestOwnedUpload(s, input))),
    /** Step 2: the server checks the stored object and creates the version. */
    complete: authedProcedure.input(z.object({ intentId: id })).mutation(async ({ ctx, input }) => {
      const result = await ctx.scope((s) => completeUpload(s, input.intentId));
      if (result.status === 'rejected') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: result.code });
      }
      return { documentId: result.document.id, versionId: result.version.id };
    }),
  }),

  /** A short-lived signed download URL. A mutation on purpose: it audits and must not be cached. */
  downloadUrl: authedProcedure
    .input(z.object({ id, versionId: id.optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        requestDownload(s, input.id, input.versionId ? { versionId: input.versionId } : {}),
      ),
    ),

  delete: authedProcedure
    .input(z.object({ id, reason: z.string().trim().min(3).max(500) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => deleteDocument(s, input.id, input.reason))),

  consent: router({
    /** Consent of the person an owner record is about: themselves, or HR with the permission. */
    record: authedProcedure
      .input(
        z.object({
          ownerEntityType: z.string().min(1).max(80),
          ownerEntityId: id,
          typeKey: z.string().max(60),
          text: z.string().trim().min(10).max(4000),
          textVersion: z.string().max(40).optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope(async (s) => {
          const owner = await resolveDocumentOwner(s, input.ownerEntityType, input.ownerEntityId);
          if (!owner.subjectUserId)
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'errors.documents.ownerHasNoSubject',
            });
          return recordConsent(s, {
            subjectUserId: owner.subjectUserId,
            typeKey: input.typeKey,
            text: input.text,
            ...(input.textVersion ? { textVersion: input.textVersion } : {}),
          });
        }),
      ),
  }),

  correction: router({
    request: authedProcedure
      .input(z.object({ id, note: z.string().trim().min(3).max(1000) }))
      .mutation(({ ctx, input }) => ctx.scope((s) => requestCorrection(s, input.id, input.note))),
    resolve: authedProcedure
      .input(z.object({ id, resolution: z.string().trim().min(3).max(1000) }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => resolveCorrection(s, input.id, input.resolution)),
      ),
  }),

  retention: router({
    due: authedProcedure.query(({ ctx }) => ctx.scope((s) => listPurgeDue(s))),
    /** The explicit confirmation step: deletes content of documents past retention. */
    confirmPurge: authedProcedure
      .input(
        z.object({
          documentIds: z.array(id).min(1).max(200),
          reason: z.string().trim().min(5).max(500),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => confirmPurge(s, input))),
  }),
});
