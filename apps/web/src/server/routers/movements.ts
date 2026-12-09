import { z } from 'zod';
import {
  cancelMovement,
  getMovement,
  listMovements,
  markPayRevisionHandled,
  movableePeople,
  movementInput,
  movementLetterLink,
  movementOptions,
  myMovements,
  pendingPayRevisions,
  proposeMovement,
  resubmitMovement,
  signMovementLetter,
} from '@solarhr/module-movements';
import { authedProcedure, router } from '../trpc';

/*
 * Transfers, promotions and redesignations (WP-55, PPL-07). Permission, scope, approval and audit
 * are the services'; approving and withdrawing go through `approvals.request.*`.
 */

const id = z.uuid();
const movementId = z.object({ movementId: id });

export const movementsRouter = router({
  list: authedProcedure
    .input(z.object({ personId: id.optional(), open: z.boolean().optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => listMovements(s, input ?? {}))),
  get: authedProcedure
    .input(movementId)
    .query(({ ctx, input }) => ctx.scope((s) => getMovement(s, input.movementId))),
  mine: authedProcedure.query(({ ctx }) => ctx.scope((s) => myMovements(s))),
  people: authedProcedure
    .input(z.object({ q: z.string().max(60) }))
    .query(({ ctx, input }) => ctx.scope((s) => movableePeople(s, input.q))),
  options: authedProcedure
    .input(z.object({ personId: id, effectiveOn: z.string().date().optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => movementOptions(s, input))),
  propose: authedProcedure
    .input(movementInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeMovement(s, input))),
  resubmit: authedProcedure.input(movementId).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => resubmitMovement(s, input.movementId));
    return { ok: true as const };
  }),
  cancel: authedProcedure
    .input(movementId.extend({ reason: z.string().trim().min(5).max(300) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => cancelMovement(s, input.movementId, input.reason));
      return { ok: true as const };
    }),
  letter: authedProcedure
    .input(movementId)
    .mutation(({ ctx, input }) => ctx.scope((s) => movementLetterLink(s, input.movementId))),
  sign: authedProcedure
    .input(
      movementId.extend({
        signature: z.object({
          method: z.enum(['typed', 'drawn']),
          typedName: z.string().trim().max(80).nullish(),
          drawnPng: z.string().max(400_000).nullish(),
          consentAccepted: z.literal(true),
        }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) =>
        signMovementLetter(s, {
          movementId: input.movementId,
          method: input.signature.method,
          typedName: input.signature.typedName ?? null,
          drawnPng: input.signature.drawnPng ?? null,
        }),
      );
      return { ok: true as const };
    }),
  payRevisions: router({
    pending: authedProcedure.query(({ ctx }) => ctx.scope((s) => pendingPayRevisions(s))),
    handled: authedProcedure
      .input(z.object({ markerId: id, reference: z.string().trim().min(2).max(100) }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => markPayRevisionHandled(s, input.markerId, input.reference));
        return { ok: true as const };
      }),
  }),
});
