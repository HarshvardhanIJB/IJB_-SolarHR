import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  committees,
  helpdeskCategories,
  helpdeskCategoryTargets,
  rolePermissions,
  roles,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import { COMMITTEE_CHANGE_ENTITY } from './constants';
import { EXTERNAL_ROLE_KEY, ROLE_GRANTS } from './permissions';
import { registerHelpdeskModule } from './register';
import { ensureHelpdeskPacks } from './seed-packs';

/*
 * Reference data of the help desk: what a real site needs and nothing invented. Permissions on the
 * starter roles, the external committee member's role, the two committees as EMPTY shells (the owner
 * decides who sits on them: raising a complaint to an empty committee is refused in words, never
 * accepted into a matter nobody can read), the approval workflow of a committee change, the starter
 * categories with their targets and the two time-limit packs (unverified). Idempotent; one named
 * item per insert, never updating what is there. No person, member or case ever goes through here.
 */

export const itemId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:helpdesk:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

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

export async function applyHelpdeskReference(input: {
  db: Database;
  orgId: string;
}): Promise<{ permissions: number; categories: number; committees: number }> {
  const { db, orgId } = input;
  registerHelpdeskModule();
  const summary = { permissions: 0, categories: 0, committees: 0 };

  await db
    .insert(roles)
    .values({
      id: itemId('role:external_member'),
      orgId,
      key: EXTERNAL_ROLE_KEY,
      name: 'External committee member',
      description: 'A person from outside the company who sits on a committee. Holds nothing else.',
      isSystem: true,
    })
    .onConflictDoNothing();

  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const permission of list) {
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: itemId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: null,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      summary.permissions += inserted.length;
    }
  }

  for (const [kind, name] of [
    ['grievance', 'Grievance Committee'],
    ['posh', 'Internal Committee'],
  ] as const) {
    const inserted = await db
      .insert(committees)
      .values({ id: itemId(`committee:${kind}`), orgId, kind, name })
      .onConflictDoNothing()
      .returning({ id: committees.id });
    summary.committees += inserted.length;
  }

  for (const c of DEFAULT_CATEGORIES) {
    const id = itemId(`category:${c.key}`);
    const inserted = await db
      .insert(helpdeskCategories)
      .values({
        id,
        orgId,
        key: c.key,
        name: c.name,
        ownerRoleKey: c.owner,
        sensitive: c.sensitive,
        sortOrder: c.sort,
      })
      .onConflictDoNothing()
      .returning({ id: helpdeskCategories.id });
    summary.categories += inserted.length;
    for (const [priority, [first, resolution]] of Object.entries(DEFAULT_TARGETS)) {
      await db
        .insert(helpdeskCategoryTargets)
        .values({
          id: itemId(`target:${c.key}:${priority}`),
          orgId,
          categoryId: id,
          priority,
          firstResponseHours: first,
          resolutionHours: resolution,
        })
        .onConflictDoNothing();
    }
  }

  const workflowId = itemId(`workflow:${COMMITTEE_CHANGE_ENTITY}:v1`);
  const [existing] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, workflowId)));
  if (!existing) {
    await insertWorkflowVersion(
      db,
      orgId,
      {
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
      } as Parameters<typeof insertWorkflowVersion>[2],
      { id: workflowId },
    );
  }

  await ensureHelpdeskPacks(db, orgId);
  return summary;
}
