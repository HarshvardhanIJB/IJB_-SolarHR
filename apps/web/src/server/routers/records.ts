import { z } from 'zod';
import {
  celebrations,
  changeDocumentLink,
  changeRequestInput,
  completeChangeDocument,
  getChangeRequest,
  listProfileChangeRequests,
  myBirthdayPreference,
  myChangeRequests,
  requestChangeDocument,
  requestMyChange,
  resubmitMyChange,
  setMyBirthdayPreference,
  withdrawMyChange,
} from '@solarhr/module-people';
import { authedProcedure, router } from '../trpc';

/*
 * Profile change requests (PPL-06) and celebrations (PPL-10). Approving and rejecting go through
 * `approvals.request.*`; revealing a sealed value stays on `people.identifiers|bank.reveal`.
 */

const id = z.uuid();
const requestId = z.object({ requestId: id });

export const recordsRouter = router({
  changes: router({
    mine: authedProcedure.query(({ ctx }) => ctx.scope((s) => myChangeRequests(s))),
    list: authedProcedure
      .input(z.object({ open: z.boolean().optional() }).optional())
      .query(({ ctx, input }) => ctx.scope((s) => listProfileChangeRequests(s, input ?? {}))),
    get: authedProcedure
      .input(requestId)
      .query(({ ctx, input }) => ctx.scope((s) => getChangeRequest(s, input.requestId))),
    request: authedProcedure
      .input(changeRequestInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => requestMyChange(s, input))),
    resubmit: authedProcedure.input(requestId).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => resubmitMyChange(s, input.requestId));
      return { ok: true as const };
    }),
    withdraw: authedProcedure.input(requestId).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => withdrawMyChange(s, input.requestId));
      return { ok: true as const };
    }),
    uploadRequest: authedProcedure
      .input(
        requestId.extend({
          title: z.string().trim().min(1).max(160),
          fileName: z.string().min(1).max(200),
          mediaType: z.string().max(100),
          sizeBytes: z.number().int().positive(),
        }),
      )
      .mutation(({ ctx, input }) => {
        const { requestId: request, ...rest } = input;
        return ctx.scope((s) => requestChangeDocument(s, request, rest));
      }),
    uploadComplete: authedProcedure
      .input(requestId.extend({ intentId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => completeChangeDocument(s, input.requestId, input.intentId)),
      ),
    download: authedProcedure
      .input(requestId.extend({ documentId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope(async (s) => {
          const link = await changeDocumentLink(s, input.requestId, input.documentId);
          return { url: link.url, fileName: link.fileName };
        }),
      ),
  }),
  celebrations: router({
    list: authedProcedure.query(({ ctx }) => ctx.scope((s) => celebrations(s))),
    preference: authedProcedure.query(({ ctx }) =>
      ctx.scope(async (s) => ({ hideBirthday: await myBirthdayPreference(s) })),
    ),
    setPreference: authedProcedure
      .input(z.object({ hideBirthday: z.boolean() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => setMyBirthdayPreference(s, input.hideBirthday));
        return { ok: true as const };
      }),
  }),
});
