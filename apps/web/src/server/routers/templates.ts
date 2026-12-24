import { z } from 'zod';
import {
  createDraftVersion,
  createTemplate,
  getRenderStatus,
  getTemplate,
  listTemplates,
  mergeFieldSchema,
  previewVersion,
  queueRender,
  saveDraft,
  submitVersionForPublish,
} from '@solarhr/core/templates';
import { authedProcedure, router } from '../trpc';

/*
 * Templates (CORE-09). Generating a PDF needs a browser, which only the worker has: `render.request`
 * queues it and `render.status` reports the result. Publishing goes through the approval engine.
 */

const id = z.uuid();
const content = {
  subject: z.string().max(300).nullish(),
  bodyHtml: z.string().min(1).max(200_000),
  fields: z.array(mergeFieldSchema).max(100),
  options: z
    .object({
      letterhead: z.boolean().optional(),
      /** Paper size and orientation of the PDF; A4 portrait when left out. */
      page: z
        .object({
          size: z.enum(['A4', 'A3']).optional(),
          orientation: z.enum(['portrait', 'landscape']).optional(),
        })
        .optional(),
    })
    .optional(),
};
/** Money is sent as a digit string of paise; JSON has no bigint. */
const mergeData = z.record(
  z.string().max(60),
  z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()]),
);

export const templates = router({
  list: authedProcedure.query(({ ctx }) => ctx.scope((s) => listTemplates(s))),
  get: authedProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getTemplate(s, input.id))),

  create: authedProcedure
    .input(
      z.object({
        key: z.string().min(1).max(60),
        kind: z.enum(['letter', 'email', 'form']),
        name: z.string().trim().min(1).max(120),
        description: z.string().max(500).nullish(),
        numberKind: z.string().max(60).nullish(),
        documentTypeKey: z.string().max(60).nullish(),
        ...content,
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => createTemplate(s, input))),
  createDraft: authedProcedure
    .input(z.object({ templateId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => createDraftVersion(s, input.templateId))),
  saveDraft: authedProcedure
    .input(z.object({ versionId: id, ...content }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => {
        const { versionId, ...rest } = input;
        return saveDraft(s, versionId, rest);
      }),
    ),
  /** Sends the draft to the approval engine; the creator cannot approve it. */
  submit: authedProcedure
    .input(z.object({ versionId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => submitVersionForPublish(s, input.versionId))),
  /** A complete HTML document for a sandboxed frame; sensitive fields stay masked. */
  preview: authedProcedure
    .input(z.object({ versionId: id, data: mergeData }))
    .mutation(({ ctx, input }) => ctx.scope((s) => previewVersion(s, input.versionId, input.data))),

  render: router({
    request: authedProcedure
      .input(
        z.object({
          templateKey: z.string().max(60),
          data: mergeData,
          // Entity (letterhead), department and person come from the owner record on the server.
          ownerEntityType: z.string().max(80),
          ownerEntityId: id,
          title: z.string().max(200).optional(),
          issueDate: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          documentTypeKey: z.string().max(60).optional(),
          revealSensitive: z.boolean().optional(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => queueRender(s, input))),
    status: authedProcedure
      .input(z.object({ requestId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => getRenderStatus(s, input.requestId))),
  }),
});
