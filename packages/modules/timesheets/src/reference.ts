import { eq } from '@solarhr/db/orm';
import { timesheetSettings } from '@solarhr/db';
import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { DEFAULT_SETTINGS, WEEK_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerTimesheetsModule } from './register';

/*
 * Timesheets' reference data (WP-23), applied once per organisation: grants on the starter roles,
 * the approval workflow and the settings row a company starts with. Who fills timesheets and the
 * projects' details are the company's own: a real site enters them; the demo seed adds some.
 */

/** Returns how many role permissions were added. */
export async function applyTimesheetsReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'timesheets', ROLE_GRANTS);
  await workflowOnce(ctx, 'timesheets', `timesheets:workflow:${WEEK_ENTITY}:v1`, {
    entityType: WEEK_ENTITY,
    name: 'Timesheet week (reporting manager)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: [
      {
        name: 'Reporting manager',
        approver: { kind: 'resolver', ref: 'reporting_manager' },
        slaHours: 48,
        escalateAfterHours: 48,
        escalateTo: { kind: 'role', ref: 'hr_admin' },
      },
    ],
  });
  await ctx.once('timesheets:settings:v1', async () => {
    const [row] = await ctx.db
      .select({ id: timesheetSettings.id })
      .from(timesheetSettings)
      .where(eq(timesheetSettings.orgId, ctx.orgId));
    if (row) return false;
    await ctx.db.insert(timesheetSettings).values({ orgId: ctx.orgId, ...DEFAULT_SETTINGS });
    return true;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'timesheets',
  register: registerTimesheetsModule,
  apply: async (ctx) => {
    await applyTimesheetsReference(ctx);
  },
});
