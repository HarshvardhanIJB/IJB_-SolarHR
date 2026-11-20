import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  APPLICATION_CONSENT,
  getCandidateProfile,
  getPublicOpening,
  listMyApplications,
  listPublicOpenings,
  submitApplication,
  submitApplicationSchema,
} from '@solarhr/module-recruitment';
import { careersOrgId } from '../careers';
import { authedProcedure, publicProcedure, router } from '../trpc';

/*
 * The public career page API (WP-13). `list`, `get` and `consent` answer anyone and expose only
 * what the module's public allow-list contains. `apply`, `mine` and `me` need a signed-in
 * candidate: every application belongs to a verified candidate account.
 */

const candidateProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'candidate') {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'errors.recruitment.application.candidatesOnly',
    });
  }
  return next();
});

export const careers = router({
  list: publicProcedure
    .input(
      z
        .object({
          q: z.string().trim().max(80).optional(),
          department: z.string().max(120).optional(),
          location: z.string().max(120).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) =>
      listPublicOpenings(ctx.getDb(), await careersOrgId(), input ?? {}),
    ),
  get: publicProcedure
    .input(z.object({ slug: z.string().min(1).max(120) }))
    .query(async ({ ctx, input }) =>
      getPublicOpening(ctx.getDb(), await careersOrgId(), input.slug),
    ),
  consent: publicProcedure.query(() => APPLICATION_CONSENT),

  me: candidateProcedure.query(({ ctx }) => getCandidateProfile(ctx.db, ctx.actor)),
  mine: candidateProcedure.query(({ ctx }) => listMyApplications(ctx.db, ctx.actor)),
  submit: candidateProcedure
    .input(submitApplicationSchema)
    .mutation(({ ctx, input }) => submitApplication(ctx.db, ctx.actor, input)),
});
