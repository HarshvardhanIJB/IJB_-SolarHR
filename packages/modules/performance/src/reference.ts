import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { GOAL_CHANGE_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerPerformanceModule } from './register';

/*
 * Performance's reference data (WP-50), applied once per organisation: grants on the starter roles
 * and the workflow of a goal change after the lock date (data: the person's reporting manager, HR
 * as the fallback). Goals and cycles are the company's own plan: a real site enters them; the demo
 * seed adds invented goals.
 */

/** Returns how many role permissions were added. */
export async function applyPerformanceReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'performance', ROLE_GRANTS);
  await workflowOnce(ctx, 'performance', `performance:workflow:${GOAL_CHANGE_ENTITY}:v1`, {
    entityType: GOAL_CHANGE_ENTITY,
    name: 'Goal change after the lock date (the manager agrees)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: [
      {
        name: 'Reporting manager',
        approver: { kind: 'resolver', ref: 'reporting_manager' },
        slaHours: 72,
        escalateAfterHours: 72,
        escalateTo: { kind: 'role', ref: 'hr_admin' },
      },
    ],
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'performance',
  register: registerPerformanceModule,
  apply: async (ctx) => {
    await applyPerformanceReference(ctx);
  },
});
