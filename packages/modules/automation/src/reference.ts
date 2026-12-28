import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { APPROVAL_ENTITY, APPROVER_RESOLVER, ROLE_GRANTS } from './permissions';
import { registerAutomationModule } from './register';

/*
 * What a real site needs for automation: the permissions on the starter roles and the approval
 * workflow of a rule. No rule, address or task is ever made here.
 */

/** Returns how many role permissions were added. */
export async function applyAutomationReference(
  ctx: ReferenceContext,
): Promise<{ permissions: number }> {
  const permissions = await grantOnce(ctx, 'automation', ROLE_GRANTS);
  await workflowOnce(ctx, 'automation', `automation:workflow:${APPROVAL_ENTITY}:v1`, {
    entityType: APPROVAL_ENTITY,
    name: 'Automation rule that changes a field or calls a webhook (a second user approves)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [
      {
        name: 'Another rule approver',
        approver: { kind: 'resolver', ref: APPROVER_RESOLVER },
        slaHours: 72,
        escalateAfterHours: 72,
        escalateTo: { kind: 'role', ref: 'admin' },
      },
    ],
  });
  return { permissions };
}

export const reference = defineReferenceData({
  module: 'automation',
  register: registerAutomationModule,
  apply: async (ctx) => {
    await applyAutomationReference(ctx);
  },
});
