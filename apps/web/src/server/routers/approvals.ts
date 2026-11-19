import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import {
  approveRequest,
  createDelegation,
  DomainError,
  getRequestDetail,
  inboxCounts,
  listInbox,
  listMyDelegations,
  listMyRequests,
  reassignApproval,
  rejectRequest,
  revokeDelegation,
  searchRequests,
  sendBackRequest,
  withdrawRequest,
  withScope,
} from '@solarhr/core';
import { authedProcedure, router } from '../trpc';

/*
 * Approval inbox (CORE-05). Every procedure runs in a scoped transaction; who may see or act on
 * a request is decided by the engine (maker, approver, delegate, or reader in scope).
 * Candidates never use the inbox.
 */

const staffProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'staff') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  }
  return next();
});

const id = z.uuid();
const comment = z.string().trim().max(2000);
const statuses = z.enum(['pending', 'approved', 'rejected', 'sent_back', 'withdrawn']);
const page = {
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
};
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const approvals = router({
  inbox: router({
    /** Pending approvals of the signed-in user (incl. delegated), counted by entity type. */
    counts: staffProcedure.query(({ ctx }) => ctx.scope((s) => inboxCounts(s))),
    list: staffProcedure
      .input(z.object({ entityType: z.string().max(80).optional(), ...page }).optional())
      .query(({ ctx, input }) => ctx.scope((s) => listInbox(s, input ?? {}))),
  }),

  request: router({
    /** One request with its steps, assignments and approval trail (oldest first). */
    get: staffProcedure
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => getRequestDetail(s, input.id))),
    approve: staffProcedure
      .input(z.object({ id, comment: comment.optional(), onBehalfOf: id.optional() }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          approveRequest(s, input.id, {
            comment: input.comment ?? null,
            ...(input.onBehalfOf ? { onBehalfOf: input.onBehalfOf } : {}),
          }),
        ),
      ),
    reject: staffProcedure
      .input(z.object({ id, comment: comment.min(1), onBehalfOf: id.optional() }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          rejectRequest(s, input.id, {
            comment: input.comment,
            ...(input.onBehalfOf ? { onBehalfOf: input.onBehalfOf } : {}),
          }),
        ),
      ),
    sendBack: staffProcedure
      .input(z.object({ id, comment: comment.min(1), onBehalfOf: id.optional() }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          sendBackRequest(s, input.id, {
            comment: input.comment,
            ...(input.onBehalfOf ? { onBehalfOf: input.onBehalfOf } : {}),
          }),
        ),
      ),
    withdraw: staffProcedure
      .input(z.object({ id, comment: comment.optional() }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => withdrawRequest(s, input.id, { comment: input.comment ?? null })),
      ),
    /** Admin: move a pending assignment (or add an approver to an unassigned step). */
    reassign: staffProcedure
      .input(
        z.object({
          requestId: id,
          assignmentId: id.optional(),
          toUserId: id,
          comment: comment.min(1),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          reassignApproval(s, {
            requestId: input.requestId,
            toUserId: input.toUserId,
            comment: input.comment,
            ...(input.assignmentId ? { assignmentId: input.assignmentId } : {}),
          }),
        ),
      ),
    /** Requests in the user's scope for approvals.request.read (authorised readers). */
    search: staffProcedure
      .input(
        z
          .object({
            status: statuses.optional(),
            entityType: z.string().max(80).optional(),
            ...page,
          })
          .optional(),
      )
      .query(({ ctx, input }) => ctx.scope((s) => searchRequests(s, input ?? {}))),
  }),

  /** Approves several requests; each in its own transaction, with a result per item. */
  bulkApprove: staffProcedure
    .input(z.object({ ids: z.array(id).min(1).max(100), comment: comment.optional() }))
    .mutation(async ({ ctx, input }) => {
      const results: { id: string; ok: boolean; status?: string; error?: string }[] = [];
      for (const requestId of [...new Set(input.ids)]) {
        try {
          const request = await withScope(ctx.db, ctx.actor, (s) =>
            approveRequest(s, requestId, { comment: input.comment ?? null }),
          );
          results.push({ id: requestId, ok: true, status: request.status });
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          results.push({ id: requestId, ok: false, error: error.code });
        }
      }
      return results;
    }),

  mine: router({
    /** Requests the signed-in user made or submitted. */
    list: staffProcedure
      .input(z.object({ status: statuses.optional(), ...page }).optional())
      .query(({ ctx, input }) => ctx.scope((s) => listMyRequests(s, input ?? {}))),
  }),

  delegations: router({
    list: staffProcedure.query(({ ctx }) => ctx.scope((s) => listMyDelegations(s))),
    create: staffProcedure
      .input(
        z.object({
          delegateId: id,
          startsOn: date,
          endsOn: date,
          entityTypes: z.array(z.string().max(80)).max(20).optional(),
          reason: z.string().trim().max(500).optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          createDelegation(s, {
            delegateId: input.delegateId,
            startsOn: input.startsOn,
            endsOn: input.endsOn,
            entityTypes: input.entityTypes ?? null,
            reason: input.reason ?? null,
          }),
        ),
      ),
    revoke: staffProcedure
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => revokeDelegation(s, input.id))),
  }),
});
