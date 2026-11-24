import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { approveRequest, DomainError, withScope } from '@solarhr/core';
import {
  delegateCandidates,
  isBulkSafe,
  delegationsView,
  inboxView,
  loadHome,
  loadOrganisation,
  loadTeam,
  mineView,
  navigationFor,
} from '@solarhr/module-home';
import { authedProcedure, router } from '../trpc';

/*
 * Home, team and organisation spaces and the approvals inbox (WP-24). Every procedure goes through
 * the module's gatherers, which read the other modules under the caller's own session, so each part
 * keeps to what the person may see; this file validates the shape of the input only. Deciding an
 * approval stays with the engine's own `approvals.*` procedures. Staff only: candidates have no
 * home here.
 */

const staffProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'staff') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  }
  return next();
});

const id = z.uuid();
const status = z.enum(['pending', 'approved', 'rejected', 'sent_back', 'withdrawn']);

export const home = router({
  /** My space: punch state, what needs me, balances, holidays, my requests. */
  get: staffProcedure.query(({ ctx }) => ctx.scope((s) => loadHome(s))),
  /** Team space: the reporting line, presence, calendar, work waiting, verification status. */
  team: staffProcedure.query(({ ctx }) => ctx.scope((s) => loadTeam(s))),
  /** Organisation space: joiners, holidays, policies, vacancies, headcount. */
  organisation: staffProcedure.query(({ ctx }) =>
    ctx.scope((s) => loadOrganisation(s, { db: ctx.db })),
  ),
  /** The navigation entries this person may open, and the inbox count (no permission keys). */
  nav: staffProcedure.query(({ ctx }) => ctx.scope((s) => navigationFor(s))),

  inbox: router({
    list: staffProcedure
      .input(z.object({ entityType: z.string().max(80).optional() }).optional())
      .query(({ ctx, input }) => ctx.scope((s) => inboxView(s, { entityType: input?.entityType }))),
    /**
     * Approves several waiting requests at once, only of the kinds the inbox marks as safe in bulk
     * (routine, no effect on pay: see `pure/kinds.ts`). Anything else is refused per item and left
     * untouched: it has to be opened. Each item is decided in its own transaction by the engine,
     * which still refuses the maker; the result says what happened to each.
     */
    bulkApprove: staffProcedure
      .input(
        z.object({
          ids: z.array(id).min(1).max(100),
          comment: z.string().trim().max(2000).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const waiting = await ctx.scope((s) => inboxView(s));
        const typeOf = new Map(waiting.rows.map((row) => [row.requestId, row.entityType]));
        const results: { id: string; ok: boolean; status?: string; error?: string }[] = [];
        for (const requestId of [...new Set(input.ids)]) {
          const type = typeOf.get(requestId);
          if (!type || !isBulkSafe(type)) {
            results.push({ id: requestId, ok: false, error: 'errors.home.notBulkSafe' });
            continue;
          }
          try {
            const request = await withScope(ctx.db, ctx.actor, (s) =>
              approveRequest(s, requestId, { comment: input.comment || null }),
            );
            results.push({ id: requestId, ok: true, status: request.status });
          } catch (error) {
            if (!(error instanceof DomainError)) throw error;
            results.push({ id: requestId, ok: false, error: error.code });
          }
        }
        return results;
      }),
    mine: staffProcedure
      .input(z.object({ status: status.optional() }).optional())
      .query(({ ctx, input }) => ctx.scope((s) => mineView(s, { status: input?.status }))),
  }),

  delegations: router({
    list: staffProcedure.query(({ ctx }) => ctx.scope((s) => delegationsView(s))),
    candidates: staffProcedure
      .input(z.object({ q: z.string().trim().min(2).max(60) }))
      .query(({ ctx, input }) => ctx.scope((s) => delegateCandidates(s, input.q))),
  }),
});
