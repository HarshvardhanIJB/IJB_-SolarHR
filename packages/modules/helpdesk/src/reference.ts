import { and, eq } from '@solarhr/db/orm';
import { committees, helpdeskCategories, helpdeskCategoryTargets, roles } from '@solarhr/db';
import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { packsReference } from '@solarhr/module-rules';
import { COMMITTEE_CHANGE_ENTITY } from './constants';
import { HELPDESK_PACKS } from './packs';
import { EXTERNAL_ROLE_KEY, ROLE_GRANTS } from './permissions';
import { registerHelpdeskModule } from './register';

/*
 * Reference data of the help desk: what a real site needs and nothing invented, applied once per
 * organisation. The external committee member's role, permissions on the starter roles, the two
 * committees as EMPTY shells (the owner decides who sits on them: raising a complaint to an empty
 * committee is refused in words, never accepted into a matter nobody can read), the approval
 * workflow of a committee change, the starter help categories with their targets, and the SHAPE of
 * the two time-limit packs. The limits themselves (complaint, inquiry, report, action and appeal
 * times; grievance stage days; reopen days) are the company's to enter in the rules studio, with its
 * lawyer: until they are, a complaint is refused in words, never filed against a guess. No person,
 * member or case ever goes through here.
 */

export const DEFAULT_CATEGORIES = [
  { key: 'pay', name: 'Pay and payslips', owner: 'payroll', sensitive: false, sort: 10 },
  { key: 'leave', name: 'Leave and attendance', owner: 'hr_executive', sensitive: false, sort: 20 },
  {
    key: 'letters',
    name: 'Letters and documents',
    owner: 'hr_executive',
    sensitive: false,
    sort: 30,
  },
  {
    key: 'benefits',
    name: 'Benefits and reimbursements',
    owner: 'hr_executive',
    sensitive: false,
    sort: 40,
  },
  {
    key: 'assets',
    name: 'Laptop, phone and equipment',
    owner: 'hr_executive',
    sensitive: false,
    sort: 50,
  },
  {
    key: 'personal',
    name: 'A personal or medical matter',
    owner: 'hr_admin',
    sensitive: true,
    sort: 60,
  },
  { key: 'other', name: 'Something else', owner: 'hr_executive', sensitive: false, sort: 90 },
] as const;

/** Hours of working time: [first response, resolution] by priority. Settings, changed on the categories screen. */
export const DEFAULT_TARGETS = {
  low: [24, 120],
  normal: [8, 72],
  high: [4, 24],
  urgent: [2, 8],
} as const;

/** Returns how many role permissions, categories and committees were added. */
export async function applyHelpdeskReference(
  ctx: ReferenceContext,
): Promise<{ permissions: number; categories: number; committees: number }> {
  const summary = { permissions: 0, categories: 0, committees: 0 };

  // The role first: the grants below look it up.
  await ctx.once(`helpdesk:role:${EXTERNAL_ROLE_KEY}`, async () => {
    const inserted = await ctx.db
      .insert(roles)
      .values({
        id: ctx.id(`helpdesk:role:${EXTERNAL_ROLE_KEY}`),
        orgId: ctx.orgId,
        key: EXTERNAL_ROLE_KEY,
        name: 'External committee member',
        description:
          'A person from outside the company who sits on a committee. Holds nothing else.',
        isSystem: true,
      })
      .onConflictDoNothing()
      .returning({ id: roles.id });
    return inserted.length > 0;
  });
  summary.permissions = await grantOnce(ctx, 'helpdesk', ROLE_GRANTS);

  for (const [kind, name] of [
    ['grievance', 'Grievance Committee'],
    ['posh', 'Internal Committee'],
  ] as const) {
    await ctx.once(`helpdesk:committee:${kind}`, async () => {
      const [existing] = await ctx.db
        .select({ id: committees.id })
        .from(committees)
        .where(and(eq(committees.orgId, ctx.orgId), eq(committees.kind, kind)));
      if (existing) return false;
      await ctx.db
        .insert(committees)
        .values({ id: ctx.id(`helpdesk:committee:${kind}`), orgId: ctx.orgId, kind, name });
      summary.committees += 1;
      return true;
    });
  }

  for (const c of DEFAULT_CATEGORIES) {
    await ctx.once(`helpdesk:category:${c.key}`, async () => {
      const [existing] = await ctx.db
        .select({ id: helpdeskCategories.id })
        .from(helpdeskCategories)
        .where(and(eq(helpdeskCategories.orgId, ctx.orgId), eq(helpdeskCategories.key, c.key)));
      if (existing) return false;
      const id = ctx.id(`helpdesk:category:${c.key}`);
      await ctx.db.insert(helpdeskCategories).values({
        id,
        orgId: ctx.orgId,
        key: c.key,
        name: c.name,
        ownerRoleKey: c.owner,
        sensitive: c.sensitive,
        sortOrder: c.sort,
      });
      for (const [priority, [first, resolution]] of Object.entries(DEFAULT_TARGETS)) {
        await ctx.db.insert(helpdeskCategoryTargets).values({
          id: ctx.id(`helpdesk:target:${c.key}:${priority}`),
          orgId: ctx.orgId,
          categoryId: id,
          priority,
          firstResponseHours: first,
          resolutionHours: resolution,
        });
      }
      summary.categories += 1;
      return true;
    });
  }

  await workflowOnce(ctx, 'helpdesk', `helpdesk:workflow:${COMMITTEE_CHANGE_ENTITY}:v1`, {
    entityType: COMMITTEE_CHANGE_ENTITY,
    name: 'Change to a committee (a second user approves)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [
      {
        name: 'HR administrator',
        approver: { kind: 'role', ref: 'hr_admin' },
        slaHours: 72,
        escalateAfterHours: 72,
        escalateTo: { kind: 'role', ref: 'admin' },
      },
    ],
  });

  await packsReference(ctx, 'helpdesk', HELPDESK_PACKS);
  return summary;
}

export const reference = defineReferenceData({
  module: 'helpdesk',
  register: registerHelpdeskModule,
  apply: async (ctx) => {
    await applyHelpdeskReference(ctx);
  },
});
