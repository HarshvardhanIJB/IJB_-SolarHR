import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { salaryComponents } from '@solarhr/db';
import { APPROVE_ENTITY, VERIFY_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerIncentivesModule } from './register';
import { statementTemplateReference } from './seed-template';

/*
 * Incentives' reference data (WP-44), applied once per organisation: grants on the starter roles, the
 * two approval routes of a cycle (verification by payroll, approval by an HR administrator, as data),
 * the salary component incentives are paid under and the statement's document type and template.
 * No invented value: schemes are the company's own, each its own rule pack made when HR defines it
 * (the demo seed adds invented ones). Until a scheme has an approved version the screens say so.
 */

const WORKFLOWS = [
  {
    entityType: VERIFY_ENTITY,
    name: 'Incentive cycle verification',
    fallbackRoleKey: 'hr_admin',
    approver: { kind: 'role' as const, ref: 'payroll' },
  },
  {
    entityType: APPROVE_ENTITY,
    name: 'Incentive cycle approval',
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

/** Returns how many role permissions were added. */
export async function applyIncentivesReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'incentives', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'incentives', `incentives:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: workflow.fallbackRoleKey,
      steps: [
        {
          name: workflow.name,
          approver: workflow.approver,
          slaHours: 48,
          escalateAfterHours: 48,
          escalateTo: { kind: 'role', ref: 'admin' },
        },
      ],
    });
  }
  await ctx.once(`incentives:component:${INCENTIVE_COMPONENT.code}`, async () => {
    const inserted = await ctx.db
      .insert(salaryComponents)
      .values({
        id: ctx.id(`incentives:component:${INCENTIVE_COMPONENT.code}`),
        orgId: ctx.orgId,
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
      .onConflictDoNothing()
      .returning({ id: salaryComponents.id });
    return inserted.length > 0;
  });
  await statementTemplateReference(ctx);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'incentives',
  register: registerIncentivesModule,
  apply: async (ctx) => {
    await applyIncentivesReference(ctx);
  },
});
