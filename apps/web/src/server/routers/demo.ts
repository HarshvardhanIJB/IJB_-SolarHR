import { TRPCError } from '@trpc/server';
import { hasPermission } from '@solarhr/core';
import { z } from 'zod';
import {
  createSuggestion,
  listSuggestionPages,
  listSuggestions,
  markSuggestionNoted,
  MAX_PAGE_PATH_LENGTH,
  MAX_SUGGESTION_LENGTH,
  requireDemoMode,
} from '@solarhr/module-demo';
import { authedProcedure, router } from '../trpc';

/*
 * Demo site suggestions. Every procedure refuses (NOT_FOUND) unless DEMO_MODE is on: with it off
 * nothing here is reachable. Leaving a suggestion is open to every signed-in person; reading,
 * exporting and marking as noted need the demo.suggestion.* permissions (admin and HR admin).
 */

const filter = z.object({
  pagePath: z.string().max(MAX_PAGE_PATH_LENGTH).optional(),
  status: z.enum(['new', 'noted']).optional(),
});

/** Signed in, demo mode on (checked first: off means not found for everyone), then the permission. */
const demoPermission = (permission: string) =>
  authedProcedure
    .meta({ permissions: [permission] })
    .use(({ next }) => {
      requireDemoMode();
      return next();
    })
    .use(({ ctx, next }) => {
      if (!hasPermission(ctx.actor, permission)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
      }
      return next();
    });
const read = demoPermission('demo.suggestion.read');
const manage = demoPermission('demo.suggestion.manage');

const view = (row: Awaited<ReturnType<typeof listSuggestions>>[number]) => ({
  id: row.id,
  pagePath: row.pagePath,
  roleKey: row.roleKey,
  text: row.body,
  createdAt: row.createdAt.toISOString(),
  notedAt: row.notedAt ? row.notedAt.toISOString() : null,
});

export const demo = router({
  suggestions: router({
    create: authedProcedure
      .input(
        z.object({
          pagePath: z.string().max(2000),
          text: z.string().max(MAX_SUGGESTION_LENGTH + 500),
        }),
      )
      .mutation(({ ctx, input }) => {
        requireDemoMode();
        return ctx.scope((s) => createSuggestion(s, input));
      }),
    list: read.input(filter).query(async ({ ctx, input }) => {
      requireDemoMode();
      return (await ctx.scope((s) => listSuggestions(s, input))).map(view);
    }),
    pages: read.query(({ ctx }) => {
      requireDemoMode();
      return ctx.scope((s) => listSuggestionPages(s));
    }),
    markNoted: manage.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
      requireDemoMode();
      return view(await ctx.scope((s) => markSuggestionNoted(s, input.id)));
    }),
  }),
});
