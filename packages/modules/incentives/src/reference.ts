import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  rolePermissions,
  roles,
  salaryComponents,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import { APPROVE_ENTITY, VERIFY_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerIncentivesModule } from './register';
import { seedStatementTemplate } from './seed-template';
import { stableId } from './ids';

/*
 * Reference data of incentives: what every installation needs and no invented value. One clearly
 * named item per insert (a role-permission grant, a workflow, the pay component, the statement
 * template), idempotent, never updating what exists. Scheme packs are made by HR per scheme (each
 * scheme is its own pack), so there is no standing pack here: until a scheme has an approved
 * version the screens say no scheme is set up yet. The demo seed calls this, then adds invented data.
 * When `@solarhr/core/reference` reaches main this becomes `defineReferenceData` with one `once` key per item.
 */

const WORKFLOWS = [
  {
    entityType: VERIFY_ENTITY,
    name: 'Incentive cycle verification (payroll team)',
    fallbackRoleKey: 'hr_admin',
    approver: { kind: 'role' as const, ref: 'payroll' },
  },
  {
    entityType: APPROVE_ENTITY,
    name: 'Incentive cycle approval (HR administrator)',
    fallbackRoleKey: 'admin',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
  },
];

/** The salary component incentives are paid under: its category (commission) decides what wage bases it joins. */
export const INCENTIVE_COMPONENT = {
  code: 'incentive',
  label: 'Incentive',
  category: 'commission',
} as const;

export async function applyIncentivesReference(ctx: {
  db: Database;
  orgId: string;
}): Promise<{ permissions: number }> {
  const { db, orgId } = ctx;
  registerIncentivesModule();
  let permissions = 0;
  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const entry of list) {
      const [permission, limit] = typeof entry === 'string' ? [entry, null] : entry;
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: stableId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: limit,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      permissions += inserted.length;
    }
  }
  for (const workflow of WORKFLOWS) {
    const id = stableId(`workflow:${workflow.entityType}:v1`);
    const [existing] = await db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (existing) continue;
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: workflow.entityType,
        name: workflow.name,
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: workflow.fallbackRoleKey,
        steps: [
          {
            name: workflow.name.replace(/ \(.*\)$/, ''),
            approver: workflow.approver,
            slaHours: 48,
            escalateAfterHours: 48,
            escalateTo: { kind: 'role' as const, ref: 'admin' },
          },
        ],
      },
      { id },
    );
  }
  await db
    .insert(salaryComponents)
    .values({
      id: stableId(`component:${INCENTIVE_COMPONENT.code}`),
      orgId,
      code: INCENTIVE_COMPONENT.code,
      revision: 1,
      label: INCENTIVE_COMPONENT.label,
      category: INCENTIVE_COMPONENT.category,
      formula: '₹0',
      paid: true,
      taxable: true,
      prorate: false,
      description:
        'Paid from an approved incentive cycle, as an earning of one payroll run. Its category decides which wage bases it joins.',
    })
    .onConflictDoNothing();
  await seedStatementTemplate(db, orgId);
  return { permissions };
}
