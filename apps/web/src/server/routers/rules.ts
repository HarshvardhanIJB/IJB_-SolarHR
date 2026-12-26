import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { fieldValueSchema, RulesError, scopeSchema, dateSchema } from '@solarhr/rules';
import {
  compareVersions,
  createDraft,
  discardDraft,
  dryRunTable,
  exportPackFile,
  exportTable,
  getPackView,
  getPin,
  getVersionDetail,
  importPackFile,
  listDrafts,
  listPackItems,
  packChangeLog,
  payrollBlockers,
  regimeByState,
  reopenField,
  RuleInvalidError,
  rulesPermissions as p,
  saveDraft,
  signoffQueue,
  submitDraft,
  summariseDraft,
  tableTemplate,
  testFormula,
  uploadTableDraft,
  validateDraft,
  verifyField,
  whatChangedSince,
  withdrawDraft,
} from '@solarhr/module-rules';
import { permissionProcedure, router } from '../trpc';

/*
 * The rules studio (WP-06): rule packs in the database, edited through approval, uploaded from
 * Excel, signed off value by value. Routers stay thin; the module's services decide. Problems
 * with a draft come back as `issues` on the field they belong to, never as an error string.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ident = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
/** A source's link is shown as a link: web addresses only. */
const webUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === '' || /^https?:\/\/\S+$/i.test(v), 'Use an http or https address.');
const base64 = z.string().min(1).max(7_200_000);

/** Scope selectors of the screens: state, entity and grade are optional. */
const scopeInput = z.object({
  state: z
    .string()
    .regex(/^[A-Z]{2,3}$/)
    .optional(),
  entity: z.string().max(64).optional(),
  grade: z.string().max(64).optional(),
});
const toScope = (input: z.infer<typeof scopeInput>) =>
  scopeSchema.parse({
    country: 'IN',
    ...(input.state ? { state: input.state } : {}),
    ...(input.entity ? { entity: input.entity } : {}),
    ...(input.grade ? { grade: input.grade } : {}),
  });

const read = permissionProcedure(p['rules.pack.read']);
const manage = permissionProcedure(p['rules.version.manage']);
const verify = permissionProcedure(p['rules.value.verify']);

/** Engine failures (a bad pin, an unknown version) are the caller's mistake, not a server error. */
async function engine<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RulesError) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'errors.rules.engine', cause: error });
    }
    throw error;
  }
}

/** A draft with problems is a normal outcome: the issues come back next to the field. */
async function withIssues<T>(work: () => Promise<T>) {
  try {
    return { ok: true as const, value: await work() };
  } catch (error) {
    if (error instanceof RuleInvalidError) return { ok: false as const, issues: error.issues };
    throw error;
  }
}

const patch = z.object({
  values: z.record(ident, fieldValueSchema).optional(),
  effectiveFrom: date.optional(),
  effectiveTo: date.nullable().optional(),
  scope: scopeSchema.optional(),
  regime: z.enum(['old_act', 'new_code']).nullable().optional(),
  changeNote: z.string().max(2000).optional(),
  provenance: z
    .record(
      ident,
      z.object({
        sources: z
          .array(
            z.object({
              id: z.string().max(64).optional(),
              title: z.string().min(1).max(300),
              url: webUrl.optional(),
              kind: z.enum(['primary', 'official_summary', 'secondary', 'catalogue']).optional(),
              accessed: dateSchema.optional(),
              // The citation of a government source. Left out, what is stored is kept.
              issuer: z.string().max(200).optional(),
              number: z.string().max(120).optional(),
              date: dateSchema.optional(),
              section: z.string().max(200).optional(),
            }),
          )
          .max(10)
          .optional(),
        confidence: z.enum(['assumed', 'secondary_only', 'primary_confirmed']).optional(),
        note: z.string().max(1000).nullable().optional(),
      }),
    )
    .optional(),
});

export const rules = router({
  packs: router({
    list: read
      .input(z.object({ asOf: date, ...scopeInput.shape }))
      .query(({ ctx, input }) => ctx.scope((s) => listPackItems(s, input.asOf, toScope(input)))),
    get: read
      .input(z.object({ key: ident, asOf: date, ...scopeInput.shape }))
      .query(({ ctx, input }) =>
        ctx.scope((s) => getPackView(s, input.key, input.asOf, toScope(input))),
      ),
    regimes: read
      .input(z.object({ key: ident, asOf: date }))
      .query(({ ctx, input }) => ctx.scope((s) => regimeByState(s, input.key, input.asOf))),
    blockers: read
      .input(z.object({ asOf: date, state: scopeInput.shape.state }))
      .query(({ ctx, input }) =>
        ctx.scope((s) =>
          payrollBlockers(s, { asOf: input.asOf, ...(input.state ? { state: input.state } : {}) }),
        ),
      ),
  }),

  versions: router({
    get: read
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => getVersionDetail(s, input.id))),
    /** What approving a draft changes, with the problems it still has. */
    summary: read
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => summariseDraft(s, input.id))),
    drafts: read.query(({ ctx }) => ctx.scope((s) => listDrafts(s))),
    create: manage
      .input(
        z.object({
          mode: z.enum(['new_effective', 'correction']),
          baseVersionId: id,
          effectiveFrom: date.optional(),
          effectiveTo: date.nullable().optional(),
          scope: scopeSchema.optional(),
          regime: z.enum(['old_act', 'new_code']).nullable().optional(),
          changeNote: z.string().max(2000).optional(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => createDraft(s, input))),
    save: manage
      .input(z.object({ id, patch }))
      .mutation(({ ctx, input }) => ctx.scope((s) => saveDraft(s, input.id, input.patch))),
    validate: read
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => validateDraft(s, input.id))),
    submit: manage.input(z.object({ id })).mutation(async ({ ctx, input }) => {
      const result = await withIssues(() => ctx.scope((s) => submitDraft(s, input.id)));
      return result.ok ? { ok: true as const, version: result.value } : result;
    }),
    withdraw: manage
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => withdrawDraft(s, input.id))),
    discard: manage
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => discardDraft(s, input.id))),
  }),

  signoff: router({
    queue: read
      .input(z.object({ versionId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => signoffQueue(s, input.versionId))),
    verify: verify
      .input(
        z.object({
          versionId: id,
          field: ident,
          note: z.string().trim().min(3).max(1000),
          source: z
            .object({
              title: z.string().trim().min(1).max(300),
              url: webUrl.optional(),
              kind: z.enum(['primary', 'secondary', 'catalogue']).optional(),
            })
            .optional(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => verifyField(s, input))),
    reopen: verify
      .input(z.object({ versionId: id, field: ident, reason: z.string().trim().min(3).max(500) }))
      .mutation(({ ctx, input }) => ctx.scope((s) => reopenField(s, input))),
  }),

  changelog: router({
    pack: read
      .input(z.object({ packKey: ident, from: date.optional(), to: date.optional() }))
      .query(({ ctx, input }) => ctx.scope((s) => packChangeLog(s, input))),
    compare: read
      .input(z.object({ a: id, b: id }))
      .query(({ ctx, input }) =>
        engine(() => ctx.scope((s) => compareVersions(s, input.a, input.b))),
      ),
    /** What changed since a stored calculation (for example a payroll run) was pinned. */
    since: read
      .input(
        z.object({
          refType: z.string().max(64),
          refId: z.string().max(128),
          asOf: date,
          ...scopeInput.shape,
        }),
      )
      .query(({ ctx, input }) =>
        engine(() =>
          ctx.scope(async (s) => {
            const stored = await getPin(s, input.refType, input.refId);
            if (!stored)
              throw new TRPCError({ code: 'NOT_FOUND', message: 'errors.rules.pinNotFound' });
            return whatChangedSince(s, stored.pin, { scope: toScope(input), asOf: input.asOf });
          }),
        ),
      ),
  }),

  table: router({
    template: manage
      .input(z.object({ packKey: ident, field: ident }))
      .mutation(({ ctx, input }) => ctx.scope((s) => tableTemplate(s, input))),
    export: read
      .input(z.object({ versionId: id, field: ident }))
      .mutation(({ ctx, input }) => ctx.scope((s) => exportTable(s, input))),
    dryRun: manage
      .input(
        z.object({
          packKey: ident,
          field: ident,
          fileName: z.string().min(1).max(200),
          contentBase64: base64,
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          dryRunTable(s, {
            packKey: input.packKey,
            field: input.field,
            fileName: input.fileName,
            bytes: Buffer.from(input.contentBase64, 'base64'),
          }),
        ),
      ),
    upload: manage
      .input(
        z.object({
          packKey: ident,
          field: ident,
          baseVersionId: id,
          effectiveFrom: date,
          effectiveTo: date.nullable().optional(),
          scope: scopeSchema.optional(),
          mode: z.enum(['new_effective', 'correction']).optional(),
          changeNote: z.string().max(2000).optional(),
          fileName: z.string().min(1).max(200),
          contentBase64: base64,
        }),
      )
      .mutation(({ ctx, input }) => {
        const { contentBase64, ...rest } = input;
        return ctx.scope((s) =>
          uploadTableDraft(s, { ...rest, bytes: Buffer.from(contentBase64, 'base64') }),
        );
      }),
  }),

  file: router({
    export: read
      .input(
        z.object({
          packKeys: z.array(ident).max(50).optional(),
          includeDrafts: z.boolean().optional(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => exportPackFile(s, input))),
    import: manage
      .input(z.object({ json: z.string().min(2).max(12_000_000), commit: z.boolean() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => importPackFile(s, input))),
  }),

  formula: router({
    test: read
      .input(
        z.object({
          packKey: ident,
          field: ident,
          source: z.string().max(4000).optional(),
          components: z
            .array(
              z.object({
                name: ident,
                label: z.string().max(200).optional(),
                formula: z.string().max(4000),
                eligibility: z.string().max(4000).optional(),
                result: z.enum(['money', 'number', 'boolean']).optional(),
              }),
            )
            .max(200)
            .optional(),
          inputs: z.record(
            z.string().max(64),
            z.union([z.string().max(64), z.number(), z.boolean()]),
          ),
          date,
          ...scopeInput.shape,
        }),
      )
      .mutation(({ ctx, input }) => {
        const { state, entity, grade, ...rest } = input;
        return ctx.scope((s) =>
          testFormula(s, { ...rest, scope: toScope({ state, entity, grade }) }),
        );
      }),
  }),
});
