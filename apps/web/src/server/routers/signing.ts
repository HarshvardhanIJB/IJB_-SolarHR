import { z } from 'zod';
import {
  cancelSigningRequest,
  createSigningRequest,
  declineSigning,
  getSigningRequest,
  listMySigningTasks,
  requestSigningDownload,
  signDocument,
  verifySignedDocument,
} from '@solarhr/core/esign';
import { signKitRequest } from '@solarhr/module-onboarding';
import { authedProcedure, router } from '../trpc';

/*
 * E-signature (CORE-10). The signer is always the signed-in user: no procedure takes a signer id
 * for `sign` or `decline`. Candidates sign too, so these are not staff-only.
 */

const id = z.uuid();

export const signing = router({
  create: authedProcedure
    .input(
      z.object({
        documentId: id,
        versionId: id.optional(),
        signers: z
          .array(z.object({ userId: id, roleLabel: z.string().trim().min(2).max(60) }))
          .min(1)
          .max(6),
        expiresAt: z.coerce.date(),
        title: z.string().trim().min(1).max(200).optional(),
        consentText: z.string().trim().min(20).max(1000).optional(),
        blockPlacement: z.enum(['last_page', 'own_page']).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => createSigningRequest(s, input))),

  /** Requests waiting for the signed-in user. */
  mine: authedProcedure.query(({ ctx }) => ctx.scope((s) => listMySigningTasks(s))),
  get: authedProcedure
    .input(z.object({ requestId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getSigningRequest(s, input.requestId))),
  /** Signed URL of the version the signer has to read. Audited. */
  download: authedProcedure
    .input(z.object({ requestId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestSigningDownload(s, input.requestId))),

  sign: authedProcedure
    .input(
      z.object({
        requestId: id,
        method: z.enum(['typed', 'drawn']),
        typedName: z.string().max(120).optional(),
        /** PNG of a drawn signature as base64 (from the signature pad). */
        drawnPngBase64: z.string().max(300_000).optional(),
        consentAccepted: z.literal(true),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        // A joining form's page is signed through the kit, which checks who holds the part today.
        const onForm = await signKitRequest(s, input.requestId, {
          method: input.method,
          consentAccepted: true,
          ...(input.typedName ? { typedName: input.typedName } : {}),
          ...(input.drawnPngBase64 ? { drawnPng: input.drawnPngBase64 } : {}),
        });
        if (onForm) return { versionId: onForm.versionId, completed: true, status: 'completed' };
        const result = await signDocument(s, {
          requestId: input.requestId,
          method: input.method,
          consentAccepted: true,
          ...(input.typedName ? { typedName: input.typedName } : {}),
          ...(input.drawnPngBase64
            ? { drawnPng: Buffer.from(input.drawnPngBase64, 'base64') }
            : {}),
        });
        return {
          versionId: result.versionId,
          completed: result.completed,
          status: result.request.status,
        };
      }),
    ),
  decline: authedProcedure
    .input(z.object({ requestId: id, reason: z.string().trim().min(3).max(500) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => declineSigning(s, input))),
  cancel: authedProcedure
    .input(z.object({ requestId: id, reason: z.string().trim().min(3).max(500) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => cancelSigningRequest(s, input))),

  /** Recomputes hashes of a signed document version (or of a file the caller holds). */
  verify: authedProcedure
    .input(
      z.object({
        documentId: id,
        versionId: id.optional(),
        /** Optional file to check instead of the stored object, as base64. */
        bytesBase64: z.string().max(14_000_000).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        verifySignedDocument(s, {
          documentId: input.documentId,
          ...(input.versionId ? { versionId: input.versionId } : {}),
          ...(input.bytesBase64 ? { bytes: Buffer.from(input.bytesBase64, 'base64') } : {}),
        }),
      ),
    ),
});
