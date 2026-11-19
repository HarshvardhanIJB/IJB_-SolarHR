import { z } from 'zod';
import {
  bankAccountsResource,
  corePermissions as p,
  departmentsResource,
  legalEntitiesResource,
  locationsResource,
  registrationsResource,
  roleAssignmentsResource,
  rolesResource,
  usersResource,
  type ResourceDef,
} from '@solarhr/core';
import { permissionProcedure, router } from '../trpc';

/** Resources whose activity can be read here. Modules add theirs to their own routers. */
const activityResources: Record<string, ResourceDef> = {
  'core.legal_entity': legalEntitiesResource,
  'core.legal_entity_registration': registrationsResource,
  'core.legal_entity_bank_account': bankAccountsResource,
  'core.location': locationsResource,
  'core.department': departmentsResource,
  'core.user': usersResource,
  'core.role': rolesResource,
  'core.role_assignment': roleAssignmentsResource,
};

export const audit = router({
  /** Activity log of one record (CORE-06), newest first. */
  activity: permissionProcedure(p['core.audit.read'])
    .input(
      z.object({
        entityType: z.enum(Object.keys(activityResources) as [string, ...string[]]),
        entityId: z.uuid(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const resource = activityResources[input.entityType]!;
      const rows = await ctx.scope((s) => s.activity(resource, input.entityId, input.limit));
      return rows.map((row) => ({ ...row, seq: row.seq.toString() }));
    }),
});
