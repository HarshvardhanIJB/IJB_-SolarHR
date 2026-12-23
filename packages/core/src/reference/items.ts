import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, rolePermissions, roles } from '@solarhr/db';
import { insertWorkflowVersion, type WorkflowInput } from '../approvals/workflows';
import type { ReferenceContext } from './index';

/*
 * The common kinds of reference item, each applied once through `ctx.once`. Keys:
 *   <module>:grant:<role>:<permission>    <module>:workflow:<entity type>:v<n>
 * Ids: the same names the demo seed always used, so the demo ends up identical.
 */

/** A permission on a starter role: one entry is a key, or [key, 'team' | 'self'] to limit its scope. */
export type GrantEntry = string | readonly [string, 'team' | 'self'];

/**
 * Gives `roleKey` each permission once. `idPrefix` is the module's id namespace ('' for core,
 * 'leave:' for leave). A role the organisation no longer has is recorded and skipped.
 * Returns how many grants were inserted.
 */
export async function grantOnce(
  ctx: ReferenceContext,
  module: string,
  grants: Readonly<Record<string, readonly GrantEntry[]>>,
  idPrefix = `${module}:`,
): Promise<number> {
  let added = 0;
  for (const [roleKey, list] of Object.entries(grants)) {
    const [role] = await ctx.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, ctx.orgId), eq(roles.key, roleKey)));
    for (const entry of list) {
      const [permission, scopeLimit] = typeof entry === 'string' ? [entry, null] : entry;
      await ctx.once(`${module}:grant:${roleKey}:${permission}`, async () => {
        if (!role) return false;
        const inserted = await ctx.db
          .insert(rolePermissions)
          .values({
            id: ctx.id(`${idPrefix}role-permission:${roleKey}:${permission}`),
            orgId: ctx.orgId,
            roleId: role.id,
            permission,
            scopeLimit,
          })
          .onConflictDoNothing()
          .returning({ id: rolePermissions.id });
        added += inserted.length;
        return inserted.length > 0;
      });
    }
  }
  return added;
}

/**
 * Creates the first version of an approval workflow once. `idName` is the seed's own id name
 * (e.g. 'leave:workflow:leave.cancellation:v1'); the key is `<module>:workflow:<entity type>:v<n>`.
 */
export async function workflowOnce(
  ctx: ReferenceContext,
  module: string,
  idName: string,
  input: WorkflowInput,
  version = 1,
): Promise<boolean> {
  return ctx.once(`${module}:workflow:${input.entityType}:v${version}`, async () => {
    const id = ctx.id(idName);
    const [existing] = await ctx.db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, ctx.orgId), eq(approvalWorkflows.id, id)));
    if (existing) return false;
    await insertWorkflowVersion(ctx.db, ctx.orgId, ctx.demo ? input : withoutDemoValues(input), {
      id,
    });
    return true;
  });
}

/**
 * A workflow as a real site gets it: no "(demo)" in its name and no invented thresholds. A
 * condition comparing a fact with a number or an amount (the demo's "₹12 lakh or more", "more than
 * five days") is company policy: it is dropped, so that step applies to every request until an
 * administrator sets a threshold. A condition on a yes/no fact the code works out (`hasException`,
 * `needsFinance`), or on a value read from the rules, is the module's own logic and stays.
 */
export function withoutDemoValues(input: WorkflowInput): WorkflowInput {
  return {
    ...input,
    name: input.name.replace(/\s*\(demo\)\s*/gi, ' ').trim(),
    steps: input.steps.map((step) => {
      const kept = (step.conditions ?? []).filter(
        (c) => typeof c.value === 'boolean' || c.valueFrom !== undefined,
      );
      const rest = { ...step };
      delete rest.conditions;
      return kept.length > 0 ? { ...rest, conditions: kept } : rest;
    }),
  };
}
