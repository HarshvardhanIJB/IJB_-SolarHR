import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { packsReference } from '@solarhr/module-rules';
import { ADJUSTMENT_ENTITY, CLOSE_ENTITY, OVERTIME_ENTITY, REOPEN_ENTITY } from './constants';
import { PERIOD_CLOSE_PACKS } from './packs';
import { ROLE_GRANTS } from './permissions';
import { registerPeriodCloseModule } from './register';

/*
 * Period close's reference data (WP-21), applied once per organisation: grants on the starter
 * roles, the four approval workflows and the overtime policy pack (its shape only). The overtime
 * policy's values and each legal entity's cycle (start day, cut-off, reminders) are the company's
 * own: a real site enters them; the demo seed adds invented ones.
 */

const HR_STEP = {
  name: 'HR review',
  approver: { kind: 'role' as const, ref: 'hr_admin' },
  slaHours: 48,
  escalateAfterHours: 48,
  escalateTo: { kind: 'role' as const, ref: 'admin' },
};

const WORKFLOWS = [
  {
    entityType: CLOSE_ENTITY,
    name: 'Close an attendance period (HR review)',
    fallbackRoleKey: 'admin',
    steps: [HR_STEP],
  },
  {
    entityType: REOPEN_ENTITY,
    name: 'Reopen an attendance period (HR review)',
    fallbackRoleKey: 'admin',
    steps: [HR_STEP],
  },
  {
    entityType: ADJUSTMENT_ENTITY,
    name: 'Loss of pay for a closed day (HR review)',
    fallbackRoleKey: 'admin',
    steps: [HR_STEP],
  },
  {
    entityType: OVERTIME_ENTITY,
    name: 'Overtime (reporting manager)',
    fallbackRoleKey: 'hr_admin',
    steps: [
      {
        name: 'Reporting manager',
        approver: { kind: 'resolver' as const, ref: 'reporting_manager' },
        slaHours: 48,
        escalateAfterHours: 48,
        escalateTo: { kind: 'role' as const, ref: 'hr_admin' },
      },
    ],
  },
];

/** Returns how many role permissions were added. */
export async function applyPeriodCloseReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'period-close', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'period-close', `period-close:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: workflow.fallbackRoleKey,
      steps: workflow.steps,
    });
  }
  await packsReference(ctx, 'period-close', PERIOD_CLOSE_PACKS);
  // WP-63a: days stored with an automatic check-out although the person checked out are worked out
  // again, once. Here because closed periods are known by now, and no earlier step may be first.
  await ctx.once('period-close:change:0001-automatic-checkout-rule', async () => {
    // Leave and holidays decide what a day worked out again comes to: registered here, not left
    // to whatever happened to import the leave module first.
    const { registerLeaveSeams } = await import('@solarhr/module-leave');
    registerLeaveSeams();
    const { releaseAutomaticCheckoutRule } = await import('@solarhr/module-attendance');
    await releaseAutomaticCheckoutRule(ctx.db, ctx.orgId);
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'period-close',
  register: registerPeriodCloseModule,
  apply: async (ctx) => {
    await applyPeriodCloseReference(ctx);
  },
});
