import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { CHANGE_ENTITY, LOAN_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerLoansModule } from './register';

/*
 * Loans' reference data (WP-38), applied once per organisation: grants on the starter roles and the
 * two approval routes (HR review, as data). There is no demo loan: a loan is asked for, approved
 * and paid through the product.
 */

const WORKFLOWS = [
  { entityType: LOAN_ENTITY, name: 'Loan or salary advance approval' },
  { entityType: CHANGE_ENTITY, name: 'Loan pause, early closure or write-off approval' },
];

/** Returns how many role permissions were added. */
export async function applyLoansReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'loans', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'loans', `loans:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'admin',
      steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 }],
    });
  }
  return permissions;
}

export const reference = defineReferenceData({
  module: 'loans',
  register: registerLoansModule,
  apply: async (ctx) => {
    await applyLoansReference(ctx);
  },
});
