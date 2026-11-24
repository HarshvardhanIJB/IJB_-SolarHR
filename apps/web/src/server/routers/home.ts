import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  bulkApprove,
  delegateCandidates,
  delegationsView,
  inboxView,
  loadHome,
  loadOrganisation,
  loadTeam,
  mineView,
  navigationFor,
  requestDetailView,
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
    /** Approves several waiting requests of the safe kinds at once (see the module's `bulkApprove`). */
    bulkApprove: staffProcedure
      .input(
        z.object({
          ids: z.array(id).min(1).max(100),
          comment: z.string().trim().max(2000).optional(),
        }),
      )
      .mutation(({ ctx, input }) => bulkApprove(ctx.db, ctx.actor, input)),
    /** One request for the sheet: dates in the organisation's days, and the facts the module gives. */
    detail: staffProcedure
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => requestDetailView(s, input.id))),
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
