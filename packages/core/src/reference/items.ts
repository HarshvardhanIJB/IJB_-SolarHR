import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, documentTypes, rolePermissions, roles } from '@solarhr/db';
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

/** A number or an amount (a decimal string of paise): the kind of value a threshold compares with. */
function isThreshold(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isThreshold);
  return typeof value === 'number' || (typeof value === 'string' && /^-?\d+$/.test(value));
}

/**
 * A workflow as a real site gets it: no "(demo)" in its name and no invented thresholds. A
 * condition comparing a fact with a number or an amount (the demo's "₹12 lakh or more", "more than
 * five days", "grade rank 3 or above") is company policy: the condition is dropped and its STEP
 * STAYS, so that step applies to every request (stricter, never looser) until an administrator
 * sets a threshold in the workflow screen. A condition on a yes/no fact (`hasException`,
 * `outOfBand = yes`) or on a value read from the rules is the module's own logic and stays.
 * Every step is kept, in order.
 */
export function withoutDemoValues(input: WorkflowInput): WorkflowInput {
  return {
    ...input,
    name: input.name.replace(/\s*\(demo\)\s*/gi, ' ').trim(),
    steps: input.steps.map((step) => {
      const kept = (step.conditions ?? []).filter(
        (c) => c.valueFrom !== undefined || !isThreshold(c.value),
      );
      const rest = { ...step };
      delete rest.conditions;
      return kept.length > 0 ? { ...rest, conditions: kept } : rest;
    }),
  };
}

/**
 * A document type once: `apply` (usually core's `upsertDocumentType`, which would overwrite) runs
 * only when the organisation has no type with that key yet; an existing one is adopted unchanged.
 */
export async function documentTypeOnce(
  ctx: ReferenceContext,
  key: string,
  typeKey: string,
  apply: () => Promise<unknown>,
): Promise<boolean> {
  return ctx.once(key, async () => {
    const mine = and(eq(documentTypes.orgId, ctx.orgId), eq(documentTypes.key, typeKey));
    const [existing] = await ctx.db
      .select({ id: documentTypes.id })
      .from(documentTypes)
      .where(mine);
    if (existing) {
      // Adopted: the product still files under it, so it is never removed.
      await ctx.db.update(documentTypes).set({ shipped: true }).where(mine);
      return false;
    }
    await apply();
    await ctx.db.update(documentTypes).set({ shipped: true }).where(mine);
    return true;
  });
}
