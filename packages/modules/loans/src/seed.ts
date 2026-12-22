import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, rolePermissions, roles, type Database } from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import { CHANGE_ENTITY, LOAN_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerLoansModule } from './register';

/*
 * The loans module's data: permissions on the starter roles and the two approval routes (HR review,
 * as data). There is no demo loan: a loan is asked for, approved and paid through the product.
 * Idempotent.
 */

export const demoLoanId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:loans:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const WORKFLOWS = [
  { entityType: LOAN_ENTITY, name: 'Loan or salary advance approval' },
  { entityType: CHANGE_ENTITY, name: 'Loan pause, early closure or write-off approval' },
];

export async function seedLoans(db: Database, orgId: string): Promise<{ permissions: number }> {
  registerLoansModule();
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
          id: demoLoanId(`role-permission:${roleKey}:${permission}`),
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
    const id = demoLoanId(`workflow:${workflow.entityType}:v1`);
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
        fallbackRoleKey: 'admin',
        steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 }],
      },
      { id },
    );
  }
  return { permissions };
}
