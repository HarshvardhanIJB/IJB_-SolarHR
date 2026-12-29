import { z } from 'zod';
import {
  companyApprovers,
  corePermissions as p,
  documentTypeProposalSchema,
  entityCloseCheck,
  entityProposalSchema,
  getCompanyChange,
  getEntityOverview,
  getLocationDependents,
  isRealDate,
  limitProposalSchema,
  legalEntitiesResource,
  listCompanyChanges,
  listLimits,
  locationCloseCheck,
  locationProposalSchema,
  proposeDocumentTypeChange,
  proposeEntityChange,
  proposeLimit,
  proposeLocationChange,
  getOvertimeDefault,
  getOvertimeRules,
  overtimeDefaultSchema,
  overtimeRulesOn,
  overtimeRulesSchema,
  proposeOvertimeDefault,
  proposeOvertimeRules,
} from '@solarhr/core';
import { settingMonthsByCompany } from '@solarhr/module-period-close';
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
  /** Document types: every add, change and removal is proposed by one user and approved by another. */
  documentTypes: router({
    changes: permissionProcedure('documents.type.manage').query(({ ctx }) =>
      ctx.scope((s) => listCompanyChanges(s, { subject: 'document_type' })),
    ),
    propose: permissionProcedure('documents.type.manage')
      .input(documentTypeProposalSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeDocumentTypeChange(s, input))),
  }),
  /** The overtime class new joiners get, proposed by one user and approved by another. */
  overtimeDefault: router({
    get: permissionProcedure(p['core.entity.manage']).query(({ ctx }) =>
      ctx.scope((s) => getOvertimeDefault(s)),
    ),
    changes: permissionProcedure(p['core.entity.manage']).query(({ ctx }) =>
      ctx.scope((s) => listCompanyChanges(s, { subject: 'setting' })),
    ),
    propose: permissionProcedure(p['core.entity.manage'])
      .input(overtimeDefaultSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeOvertimeDefault(s, input))),
  }),
  overtimeRules: router({
    /** The choices, and for the latest change the pay months it takes over between. */
    get: permissionProcedure(p['core.entity.manage']).query(({ ctx }) =>
      ctx.scope(async (s) => {
        const setting = await getOvertimeRules(s);
        const months = setting.since ? await settingMonthsByCompany(s, setting.since) : [];
        const applies = [];
        for (const m of months)
          applies.push({
            ...m,
            previous: await overtimeRulesOn(s.tx, s.actor.orgId, m.previousFrom),
          });
        return { ...setting, applies };
      }),
    ),
    propose: permissionProcedure(p['core.entity.manage'])
      .input(overtimeRulesSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeOvertimeRules(s, input))),
  }),
  /** One proposal with its before-and-after list, for the person it is sent to (any kind). */
  changes: router({
    get: authedProcedure
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => getCompanyChange(s, input.id))),
  }),
  /** Whether anyone else could approve a proposal; for the words on the screens. */
  approvers: authedProcedure.query(({ ctx }) => ctx.scope((s) => companyApprovers(s))),
  entities: router({
    get: permissionProcedure(p['core.entity.manage'])
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => getEntityOverview(s, input.id))),
    /** What is in the way of closing the entity on a day (open locations, seats, employments, runs). */
    closeCheck: permissionProcedure(p['core.entity.manage'])
      .input(z.object({ id, closedOn: z.string().refine(isRealDate) }))
      .query(({ ctx, input }) => ctx.scope((s) => entityCloseCheck(s, input.id, input.closedOn))),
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
    /** What is in the way of closing the location on a day. */
    closeCheck: permissionProcedure(p['core.location.manage'])
      .input(z.object({ id, closedOn: z.string().refine(isRealDate) }))
      .query(({ ctx, input }) => ctx.scope((s) => locationCloseCheck(s, input.id, input.closedOn))),
    /** Proposals about locations (waiting, decided). */
    changes: permissionProcedure(p['core.location.manage']).query(({ ctx }) =>
      ctx.scope((s) => listCompanyChanges(s, { subject: 'location' })),
    ),
    propose: permissionProcedure(p['core.location.manage'])
      .input(locationProposalSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeLocationChange(s, input))),
  }),
});
