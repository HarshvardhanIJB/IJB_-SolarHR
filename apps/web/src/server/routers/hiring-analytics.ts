import { z } from 'zod';
import {
  analyticsOptions,
  COST_KINDS,
  exportHiringList,
  hiringReport,
  listCosts,
  recordCost,
  voidCost,
} from '@solarhr/module-recruitment';
import { permissionProcedure, router } from '../trpc';

/*
 * Hiring analytics (WP-19). Every procedure needs a permission; which requisitions a caller's
 * figures and lists cover is decided by the module (its own, or all in scope).
 */

const viewer = permissionProcedure('recruitment.analytics.read');
const costManager = permissionProcedure('recruitment.cost.manage');

const id = z.uuid();
const day = z.iso.date();
const requisitionFilter = z.object({
  departmentId: id.optional(),
  locationId: id.optional(),
  legalEntityId: id.optional(),
  recruiterUserId: id.optional(),
  requisitionId: id.optional(),
});
const filter = requisitionFilter.extend({ from: day, to: day });

const costs = router({
  list: viewer
    .input(requisitionFilter)
    .query(({ ctx, input }) => ctx.scope((s) => listCosts(s, input))),
  record: costManager
    .input(
      z.object({
        requisitionId: id,
        kind: z.enum(COST_KINDS),
        amountPaise: z.string().regex(/^\d{1,15}$/),
        incurredOn: day,
        note: z.string().trim().max(300).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => recordCost(s, input))),
  void: costManager
    .input(z.object({ id, reason: z.string().trim().min(3).max(300) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => voidCost(s, input));
      return { id: input.id };
    }),
});

export const hiringAnalytics = router({
  report: viewer.input(filter).query(({ ctx, input }) => ctx.scope((s) => hiringReport(s, input))),
  options: viewer.query(({ ctx }) => ctx.scope((s) => analyticsOptions(s))),
  /** A mutation: an export is audited. */
  export: viewer
    .input(filter.extend({ pick: z.string().max(100) }))
    .mutation(async ({ ctx, input }) => {
      const { pick, ...rest } = input;
      const result = await ctx.scope((s) => exportHiringList(s, rest, pick));
      return { fileBase64: result.bytes.toString('base64'), rows: result.rows };
    }),
  costs,
});
