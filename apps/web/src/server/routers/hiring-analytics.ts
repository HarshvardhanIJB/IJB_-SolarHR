import { z } from 'zod';
import {
  analyticsOptions,
  COST_KINDS,
  hiringFigures,
  hiringList,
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
/** The period and the requisition filters: also what the download route takes. */
export const analyticsFilter = requisitionFilter.extend({ from: day, to: day });
/** Which figure's rows: `timeToFill`, `stage:new:entered`, … */
export const analyticsPick = z.string().max(100);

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
  /** Figures only: no record and no name. */
  report: viewer
    .input(analyticsFilter)
    .query(({ ctx, input }) => ctx.scope((s) => hiringFigures(s, input))),
  /** One page of the rows behind a figure. The whole list downloads from the export route. */
  list: viewer
    .input(
      analyticsFilter.extend({ pick: analyticsPick, page: z.number().int().min(1).max(1_000_000) }),
    )
    .query(({ ctx, input }) => {
      const { pick, page, ...rest } = input;
      return ctx.scope((s) => hiringList(s, rest, pick, page));
    }),
  options: viewer.query(({ ctx }) => ctx.scope((s) => analyticsOptions(s))),
  costs,
});
