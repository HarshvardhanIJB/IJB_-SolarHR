import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { payrollAdjustmentTypes } from '@solarhr/db';
import { packsReference } from '@solarhr/module-rules';
import {
  ADJUSTMENT_ENTITY,
  APPROVE_ENTITY,
  HOLD_ENTITY,
  SALARY_DAYS_WORKED,
  VERIFY_ENTITY,
} from './constants';
import { PAYROLL_RUN_PACKS } from './packs';
import { ROLE_GRANTS } from './permissions';
import { registerPayrollRunModule } from './register';

/*
 * Payroll run's reference data (WP-33), applied once per organisation: grants on the starter roles,
 * the four approval workflows (each a one-step approval held as data), the payroll policy pack (its
 * shape only) and the one one-off whose treatment is the law's: salary for days worked. The policy's
 * values, the rest of the catalogue of one-off earnings and deductions and the pay groups are the
 * company's own: a real site enters them; the demo seed adds invented ones.
 */

const WORKFLOWS = [
  {
    entityType: VERIFY_ENTITY,
    name: 'Payroll cross-verification (payroll team)',
    fallbackRoleKey: 'hr_admin',
    approver: { kind: 'role' as const, ref: 'payroll' },
  },
  {
    entityType: APPROVE_ENTITY,
    name: 'Payroll approval (HR administrator)',
    fallbackRoleKey: 'admin',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
  },
  {
    entityType: ADJUSTMENT_ENTITY,
    name: 'Payroll one-off earning or deduction (HR review)',
    fallbackRoleKey: 'admin',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
  },
  {
    entityType: HOLD_ENTITY,
    name: 'Hold of pay (HR review)',
    fallbackRoleKey: 'admin',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
  },
];

/** Returns how many role permissions were added. */
export async function applyPayrollRunReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'payroll-run', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'payroll-run', `payroll-run:workflow:${workflow.entityType}:v1`, {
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
    });
  }
  await packsReference(ctx, 'payroll-run', PAYROLL_RUN_PACKS);
  const item = `payroll-run:adjustment-type:${SALARY_DAYS_WORKED.key}`;
  await ctx.once(item, async () => {
    const inserted = await ctx.db
      .insert(payrollAdjustmentTypes)
      .values({ id: ctx.id(item), orgId: ctx.orgId, ...SALARY_DAYS_WORKED })
      .onConflictDoNothing()
      .returning({ id: payrollAdjustmentTypes.id });
    return inserted.length > 0;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'payroll-run',
  register: registerPayrollRunModule,
  apply: async (ctx) => {
    await applyPayrollRunReference(ctx);
  },
});
