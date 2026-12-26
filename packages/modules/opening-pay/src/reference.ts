import { openingPaySettings } from '@solarhr/db';
import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { BATCH_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerOpeningPayModule } from './register';

/*
 * The module's reference data, applied once per organisation: grants for payroll, the approval
 * route (a second payroll person, else an administrator) and the tolerance setting.
 */

export async function applyOpeningPayReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'opening-pay', ROLE_GRANTS);
  await workflowOnce(ctx, 'opening-pay', `opening-pay:workflow:${BATCH_ENTITY}:v1`, {
    entityType: BATCH_ENTITY,
    name: 'Pay and tax of earlier months (a second payroll person)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    // Nobody of payroll left (they made it or it is about them): an administrator, who can decide
    // a statement (no amount) and cannot decide figures, which need the right to see salary.
    fallbackRoleKey: 'admin',
    steps: [
      {
        name: 'Check against the returns filed',
        approver: { kind: 'role' as const, ref: 'payroll' },
        slaHours: 48,
        escalateAfterHours: 48,
        escalateTo: { kind: 'role' as const, ref: 'payroll' },
      },
    ],
  });
  await ctx.once('opening-pay:setting:opening_pay_settings', async () => {
    const inserted = await ctx.db
      .insert(openingPaySettings)
      .values({ orgId: ctx.orgId })
      .onConflictDoNothing()
      .returning({ id: openingPaySettings.id });
    return inserted.length > 0;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'opening-pay',
  register: registerOpeningPayModule,
  apply: async (ctx) => {
    await applyOpeningPayReference(ctx);
  },
});
