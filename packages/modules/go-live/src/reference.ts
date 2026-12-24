import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { BATCH_ENTITY, PAY_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerGoLiveModule } from './register';

/*
 * The go-live module's reference data, applied once per organisation: the permissions of the HR
 * administrator and the administrator, and the approval route of an uploaded file (a second person:
 * the administrator, as data). Nothing invented.
 */

/** Returns how many role permissions were added. */
export async function applyGoLiveReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'go-live', ROLE_GRANTS);
  await workflowOnce(ctx, 'go-live', `go-live:workflow:${BATCH_ENTITY}:v1`, {
    entityType: BATCH_ENTITY,
    name: 'Go-live import approval',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [{ name: 'Second person', approver: { kind: 'role', ref: 'admin' }, slaHours: 72 }],
  });
  // Pay goes to a second person who may see pay in clear (the payroll role holds the reveal permission;
  // the administrator does not hold it by default, so the fallback names the administrator only so that
  // the checklist can say plainly when nobody else can approve).
  await workflowOnce(ctx, 'go-live', `go-live:workflow:${PAY_ENTITY}:v1`, {
    entityType: PAY_ENTITY,
    name: 'Go-live pay import approval',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [
      {
        name: 'Second person who may see pay',
        approver: { kind: 'role', ref: 'payroll' },
        slaHours: 72,
      },
    ],
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'go-live',
  register: registerGoLiveModule,
  apply: async (ctx) => {
    await applyGoLiveReference(ctx);
  },
});
