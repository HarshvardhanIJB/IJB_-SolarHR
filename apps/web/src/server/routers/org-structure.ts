import { z } from 'zod';
import {
  annotatedHierarchy,
  applyFix,
  changeInputSchema,
  confirmReportingLine,
  createCostCentre,
  createDesignation,
  createGrade,
  decideItems,
  getBatch,
  getJobDescription,
  getPositionAsOf,
  listBatches,
  listChangeRequests,
  listCostCentres,
  listDesignations,
  listGrades,
  managerOf,
  orgPermissions as p,
  positionHistory,
  positionsAsOf,
  proposeChange,
  reportsOf,
  saveJobDescription,
  setMapping,
  submitBatch,
  updateCostCentre,
  updateDesignation,
  updateGrade,
  uploadHierarchy,
  vacancies,
} from '@solarhr/module-org';
import { permissionProcedure, router } from '../trpc';

/*
 * Organisation structure (WP-10): grades, designations, cost centres, positions, structure-change
 * requests, job descriptions and the hierarchy import. Routers stay thin: services decide.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const code = z.string().trim().min(1).max(24);

const filter = z
  .object({
    departmentIds: z.array(id).optional(),
    gradeIds: z.array(id).optional(),
    legalEntityIds: z.array(id).optional(),
    statuses: z.array(z.enum(['active', 'frozen', 'planned', 'closed'])).optional(),
    vacantOnly: z.boolean().optional(),
    unconfirmedLines: z.boolean().optional(),
  })
  .optional();

export const grades = router({
  list: permissionProcedure(p['org.grade.read']).query(({ ctx }) => ctx.scope(listGrades)),
  create: permissionProcedure(p['org.grade.manage'])
    .input(
      z.object({
        code,
        label: z.string().trim().min(1).max(80),
        rank: z.number().int().min(0).max(99),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => createGrade(s, input))),
  update: permissionProcedure(p['org.grade.manage'])
    .input(
      z.object({
        id,
        label: z.string().trim().min(1).max(80).optional(),
        rank: z.number().int().min(0).max(99).optional(),
        active: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { id: gradeId, ...rest } = input;
      return ctx.scope((s) => updateGrade(s, gradeId, rest));
    }),
});

export const designations = router({
  list: permissionProcedure(p['org.designation.read']).query(({ ctx }) =>
    ctx.scope(listDesignations),
  ),
  create: permissionProcedure(p['org.designation.manage'])
    .input(z.object({ code, name: z.string().trim().min(1).max(120) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => createDesignation(s, input))),
  update: permissionProcedure(p['org.designation.manage'])
    .input(
      z.object({
        id,
        name: z.string().trim().min(1).max(120).optional(),
        active: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { id: rowId, ...rest } = input;
      return ctx.scope((s) => updateDesignation(s, rowId, rest));
    }),
});

export const costCentres = router({
  list: permissionProcedure(p['org.cost_centre.read']).query(({ ctx }) =>
    ctx.scope(listCostCentres),
  ),
  create: permissionProcedure(p['org.cost_centre.manage'])
    .input(z.object({ code, name: z.string().trim().min(1).max(120) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => createCostCentre(s, input))),
  update: permissionProcedure(p['org.cost_centre.manage'])
    .input(
      z.object({
        id,
        name: z.string().trim().min(1).max(120).optional(),
        active: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { id: rowId, ...rest } = input;
      return ctx.scope((s) => updateCostCentre(s, rowId, rest));
    }),
});

export const positions = router({
  /** Positions as of a date (default today), with derived filled/vacant and the holder where visible. */
  list: permissionProcedure(p['org.position.read'])
    .input(z.object({ asOf: date.optional(), filter }).optional())
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        positionsAsOf(s, {
          ...(input?.asOf ? { asOf: input.asOf } : {}),
          ...(input?.filter ? { filter: input.filter } : {}),
        }),
      ),
    ),
  vacancies: permissionProcedure(p['org.position.read'])
    .input(z.object({ asOf: date.optional() }).optional())
    .query(({ ctx, input }) =>
      ctx.scope((s) => vacancies(s, input?.asOf ? { asOf: input.asOf } : {})),
    ),
  get: permissionProcedure(p['org.position.read'])
    .input(z.object({ id, asOf: date.optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => getPositionAsOf(s, input.id, input.asOf))),
  history: permissionProcedure(p['org.position.read'])
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => positionHistory(s, input.id))),
  managerOf: permissionProcedure(p['org.position.read'])
    .input(z.object({ id, asOf: date.optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => managerOf(s, input.id, input.asOf))),
  reportsOf: permissionProcedure(p['org.position.read'])
    .input(z.object({ id, asOf: date.optional(), deep: z.boolean().optional() }))
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        reportsOf(s, input.id, {
          ...(input.asOf ? { asOf: input.asOf } : {}),
          ...(input.deep ? { deep: input.deep } : {}),
        }),
      ),
    ),
  /** Proposes a structure change; it takes effect only when a second person approves it. */
  propose: permissionProcedure(p['org.position.manage'])
    .input(changeInputSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeChange(s, input))),
  confirmLine: permissionProcedure(p['org.position.manage'])
    .input(z.object({ id }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => ({ ok: Boolean(await confirmReportingLine(s, input.id)) })),
    ),
  changes: permissionProcedure(p['org.position.read'])
    .input(
      z
        .object({
          status: z
            .array(z.enum(['pending', 'approved', 'rejected', 'sent_back', 'withdrawn']))
            .optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) =>
      ctx.scope((s) => listChangeRequests(s, input?.status ? { status: input.status } : {})),
    ),
  jobDescription: router({
    get: permissionProcedure(p['org.position.read'])
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => getJobDescription(s, input.id))),
    save: permissionProcedure(p['org.position.manage'])
      .input(
        z.object({
          id,
          summary: z.string().trim().min(1).max(2000),
          responsibilities: z.array(z.string().trim().max(500)).max(60),
          requirements: z.string().trim().max(2000).nullable().optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          saveJobDescription(s, input.id, {
            summary: input.summary,
            responsibilities: input.responsibilities,
            requirements: input.requirements ?? null,
          }),
        ),
      ),
  }),
});

/** The hierarchy import. Workbooks travel as base64 (5 MB). Approval uses `approvals.request.*`. */
export const orgImport = router({
  list: permissionProcedure(p['org.import.read']).query(({ ctx }) => ctx.scope(listBatches)),
  upload: permissionProcedure(p['org.import.manage'])
    .input(
      z.object({
        fileName: z.string().trim().min(1).max(200),
        contentBase64: z.string().min(1).max(7_200_000),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        uploadHierarchy(s, {
          fileName: input.fileName,
          bytes: Buffer.from(input.contentBase64, 'base64'),
        }),
      ),
    ),
  get: permissionProcedure(p['org.import.read'])
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getBatch(s, input.id))),
  setMapping: permissionProcedure(p['org.import.manage'])
    .input(z.object({ id, mapping: z.unknown() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => setMapping(s, input.id, input.mapping))),
  fix: permissionProcedure(p['org.import.manage'])
    .input(
      z.object({
        id,
        kind: z.enum(['entity', 'department', 'phone', 'reportsTo', 'dropPerson']),
        row: z.number().int(),
        value: z.unknown().optional(),
        itemKey: z.string().max(200).optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { id: batchId, ...fix } = input;
      return ctx.scope((s) =>
        applyFix(s, batchId, {
          kind: fix.kind,
          row: fix.row,
          value: fix.value,
          ...(fix.itemKey ? { itemKey: fix.itemKey } : {}),
        }),
      );
    }),
  decide: permissionProcedure(p['org.import.manage'])
    .input(
      z.object({
        id,
        keys: z.array(z.string().max(200)).max(500),
        status: z.enum(['accepted', 'open']),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => decideItems(s, input.id, input.keys, input.status)),
    ),
  annotated: permissionProcedure(p['org.import.read'])
    .input(z.object({ id }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => ({
        fileName: 'organisation-review.xlsx',
        contentBase64: (await annotatedHierarchy(s, input.id)).toString('base64'),
      })),
    ),
  submit: permissionProcedure(p['org.import.manage'])
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => submitBatch(s, input.id))),
});
