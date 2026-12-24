import { eq } from '@solarhr/db/orm';
import { engagementAwardTypes, engagementSettings, engagementValues } from '@solarhr/db';
import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { AWARD_ENTITY } from './awards';
import { ROLE_GRANTS } from './permissions';
import { registerEngagementModule } from './register';
import { DEFAULT_SETTINGS } from './settings';

/*
 * Reference data of recognition, surveys and announcements (WP-51), applied once per organisation:
 * grants, starting company values and kinds of award (data HR edits), and the default settings. No
 * invented person, note or survey: those are the demo's.
 */

export const STARTING_VALUES = [
  { key: 'safety', name: 'Safety first', description: 'Nobody gets hurt, on any site.' },
  {
    key: 'customer',
    name: 'Customer first',
    description: 'We finish what we promised the customer.',
  },
  { key: 'ownership', name: 'Ownership', description: 'We see a problem and take it on.' },
  { key: 'teamwork', name: 'One team', description: 'Site, design and office pull together.' },
  { key: 'craft', name: 'Quality work', description: 'We build it to last twenty five years.' },
] as const;

export const STARTING_AWARD_TYPES = [
  { key: 'month', name: 'Employee of the month', description: 'Outstanding work this month.' },
  { key: 'safety', name: 'Safety champion', description: 'Kept others safe.' },
  { key: 'site', name: 'Site hero', description: 'Got a difficult site over the line.' },
] as const;

export async function applyEngagementReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'engagement', ROLE_GRANTS);
  for (const [i, value] of STARTING_VALUES.entries()) {
    await ctx.once(`engagement:value:${value.key}`, async () => {
      const rows = await ctx.db
        .insert(engagementValues)
        .values({
          id: ctx.id(`engagement:value:${value.key}`),
          orgId: ctx.orgId,
          ...value,
          sortOrder: i,
        })
        .onConflictDoNothing()
        .returning({ id: engagementValues.id });
      return rows.length > 0;
    });
  }
  for (const type of STARTING_AWARD_TYPES) {
    await ctx.once(`engagement:award-type:${type.key}`, async () => {
      const rows = await ctx.db
        .insert(engagementAwardTypes)
        .values({ id: ctx.id(`engagement:award-type:${type.key}`), orgId: ctx.orgId, ...type })
        .onConflictDoNothing()
        .returning({ id: engagementAwardTypes.id });
      return rows.length > 0;
    });
  }
  await workflowOnce(ctx, 'engagement', `engagement:workflow:${AWARD_ENTITY}:v1`, {
    entityType: AWARD_ENTITY,
    name: 'Award nomination (HR decides)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [
      {
        name: 'HR',
        approver: { kind: 'role', ref: 'hr_admin' },
        slaHours: 72,
        escalateAfterHours: 72,
        escalateTo: { kind: 'role', ref: 'admin' },
      },
    ],
  });
  await ctx.once('engagement:settings', async () => {
    const [existing] = await ctx.db
      .select({ orgId: engagementSettings.orgId })
      .from(engagementSettings)
      .where(eq(engagementSettings.orgId, ctx.orgId));
    if (existing) return false;
    await ctx.db.insert(engagementSettings).values({ orgId: ctx.orgId, ...DEFAULT_SETTINGS });
    return true;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'engagement',
  register: registerEngagementModule,
  apply: async (ctx) => {
    await applyEngagementReference(ctx);
  },
});
