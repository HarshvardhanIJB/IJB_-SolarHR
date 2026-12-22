import { createHash } from 'node:crypto';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  departments,
  performanceGoals,
  rolePermissions,
  roles,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import { GOAL_CHANGE_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerPerformanceModule } from './register';

/*
 * Demo data for the invented organisation (WP-50): permissions on the starter roles, the workflow of
 * a goal change after the lock date (data: the person's reporting manager, HR as the fallback) and a
 * few invented company and department goals so the screens are not empty. Idempotent. Nothing here
 * is a real company's plan.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:performance:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export const DEMO_COMPANY_GOALS = [
  { key: 'rooftop', title: 'Commission 120 MW of rooftop solar', unit: 'count', target: 120n },
  { key: 'safety', title: 'Zero lost-time injuries on our sites', unit: 'count', target: 1n },
  {
    key: 'margin',
    title: 'Raise project gross margin to 24 percent',
    unit: 'percent',
    target: 24n,
  },
] as const;

export async function seedPerformance(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; goals: number }> {
  registerPerformanceModule();
  let permissions = 0;
  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const entry of list) {
      const [permission, limit] = typeof entry === 'string' ? [entry, null] : entry;
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: limit,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      permissions += inserted.length;
    }
  }

  const workflowId = demoId(`workflow:${GOAL_CHANGE_ENTITY}:v1`);
  const [existing] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, workflowId)));
  if (!existing) {
    await insertWorkflowVersion(
      db,
      orgId,
      {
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
      } as Parameters<typeof insertWorkflowVersion>[2],
      { id: workflowId },
    );
  }

  let goals = 0;
  if (options.demoData !== false) {
    for (const g of DEMO_COMPANY_GOALS) {
      const inserted = await db
        .insert(performanceGoals)
        .values({
          id: demoId(`goal:company:${g.key}`),
          orgId,
          level: 'company',
          title: g.title,
          unit: g.unit,
          startValue: 0n,
          targetValue: g.target,
          currentValue: 0n,
          weight: 30,
          dueDate: '2027-03-31',
        })
        .onConflictDoNothing()
        .returning({ id: performanceGoals.id });
      goals += inserted.length;
    }
    const depts = await db
      .select({ id: departments.id, name: departments.name, code: departments.code })
      .from(departments)
      .where(eq(departments.orgId, orgId))
      .orderBy(asc(departments.code))
      .limit(3);
    for (const d of depts) {
      const inserted = await db
        .insert(performanceGoals)
        .values({
          id: demoId(`goal:department:${d.code}`),
          orgId,
          level: 'department',
          parentGoalId: demoId('goal:company:rooftop'),
          title: `${d.name}: deliver the year's rooftop plan on time`,
          departmentId: d.id,
          unit: 'percent',
          startValue: 0n,
          targetValue: 100n,
          currentValue: 0n,
          weight: 40,
          dueDate: '2027-03-31',
        })
        .onConflictDoNothing()
        .returning({ id: performanceGoals.id });
      goals += inserted.length;
    }
  }
  return { permissions, goals };
}
