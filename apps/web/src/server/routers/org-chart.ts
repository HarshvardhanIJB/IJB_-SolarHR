import { z } from 'zod';
import {
  headcountAsOf,
  orgChartAsOf,
  orgPermissions as p,
  requisitionDraftFromPosition,
} from '@solarhr/module-org';
import { permissionProcedure, router } from '../trpc';

/*
 * Org chart, hire-for-this-seat and headcount (WP-11). Read-only: a reporting-line change from the
 * chart goes through `org.positions.propose` (approval), and an inferred line is confirmed with
 * `org.positions.confirmLine`. Services decide; scope is applied inside them.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const chart = router({
  /** Seats as of a date (default today): holders where visible, context seats marked, pending changes. */
  get: permissionProcedure(p['org.position.read'])
    .input(z.object({ asOf: date.optional() }).optional())
    .query(({ ctx, input }) =>
      ctx.scope((s) => orgChartAsOf(s, input?.asOf ? { asOf: input.asOf } : {})),
    ),
  /** What a requisition for a vacant seat should be pre-filled with. Creates nothing. */
  requisitionDraft: permissionProcedure(p['org.position.read'])
    .input(z.object({ id, asOf: date.optional() }))
    .query(({ ctx, input }) =>
      ctx.scope((s) => requisitionDraftFromPosition(s, input.id, input.asOf)),
    ),
});

export const headcount = router({
  get: permissionProcedure(p['org.position.read'])
    .input(z.object({ asOf: date.optional() }).optional())
    .query(({ ctx, input }) =>
      ctx.scope((s) => headcountAsOf(s, input?.asOf ? { asOf: input.asOf } : {})),
    ),
});
