import { z } from 'zod';
import {
  companyApprovers,
  corePermissions as p,
  entityProposalSchema,
  getEntityOverview,
  getLocationDependents,
  limitProposalSchema,
  legalEntitiesResource,
  listCompanyChanges,
  listLimits,
  locationProposalSchema,
  proposeEntityChange,
  proposeLimit,
  proposeLocationChange,
} from '@solarhr/core';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Settings › Company: legal entities and locations. Reading the lists is `org.entities.list` and
 * `org.locations.list`; here are what the Company screens add: one entity with what is set up for
 * it, the proposals (one person proposes, a second approves in the approvals inbox) and the
 * reveal of a PAN. Scope and permission are decided again by the services.
 */

const id = z.uuid();

export const company = router({
  /** Limits in approval routes (the conditions the shipped routes had), set or not. */
  limits: router({
    list: permissionProcedure('approvals.workflow.manage').query(({ ctx }) =>
      ctx.scope((s) => listLimits(s)),
    ),
    /** Proposals about limits (waiting, decided). */
    changes: permissionProcedure('approvals.workflow.manage').query(({ ctx }) =>
      ctx.scope((s) => listCompanyChanges(s, { subject: 'workflow_limit' })),
    ),
    /** Proposes a limit; a second user approves it and the route gets a new version. */
    propose: permissionProcedure('approvals.workflow.manage')
      .input(limitProposalSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeLimit(s, input))),
  }),
  /** Whether anyone else could approve a proposal; for the words on the screens. */
  approvers: authedProcedure.query(({ ctx }) => ctx.scope((s) => companyApprovers(s))),
  entities: router({
    get: permissionProcedure(p['core.entity.manage'])
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => getEntityOverview(s, input.id))),
    /** Proposals about entities (waiting, decided). */
    changes: permissionProcedure(p['core.entity.manage']).query(({ ctx }) =>
      ctx.scope((s) => listCompanyChanges(s, { subject: 'entity' })),
    ),
    propose: permissionProcedure(p['core.entity.manage'])
      .input(entityProposalSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeEntityChange(s, input))),
    /** Full PAN; needs sensitive.pan.reveal and is audited. */
    revealPan: permissionProcedure(p['sensitive.pan.reveal'])
      .input(z.object({ id, reason: z.string().trim().min(3).max(200) }))
      .mutation(async ({ ctx, input }) => ({
        pan: await ctx.scope((s) =>
          s.reveal(legalEntitiesResource, input.id, 'panEnc', input.reason),
        ),
      })),
  }),
  locations: router({
    get: permissionProcedure(p['core.location.manage'])
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => getLocationDependents(s, input.id))),
    /** Proposals about locations (waiting, decided). */
    changes: permissionProcedure(p['core.location.manage']).query(({ ctx }) =>
      ctx.scope((s) => listCompanyChanges(s, { subject: 'location' })),
    ),
    propose: permissionProcedure(p['core.location.manage'])
      .input(locationProposalSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeLocationChange(s, input))),
  }),
});
