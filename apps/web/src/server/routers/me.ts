import { authedProcedure, router } from '../trpc';

export const me = router({
  /** The signed-in user's org, type and effective permissions with their scopes. */
  get: authedProcedure.query(({ ctx }) => ({
    userId: ctx.actor.userId,
    orgId: ctx.actor.orgId,
    userType: ctx.actor.userType,
    grants: ctx.actor.grants.map((grant) => ({
      permission: grant.permission,
      scopeType: grant.scopeType,
      scopeRef: grant.scopeRef,
      role: grant.roleKey,
    })),
  })),
});
