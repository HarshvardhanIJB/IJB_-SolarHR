import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  legalEntities,
  periodCloseSettings,
  roles,
  rolePermissions,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import {
  ADJUSTMENT_ENTITY,
  CLOSE_ENTITY,
  OVERTIME_ENTITY,
  REOPEN_ENTITY,
} from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerPeriodCloseModule } from './register';
import { ensurePeriodClosePacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-21): permissions on the starter roles, the four
 * approval workflows, the overtime policy pack with invented demo values and, for demo
 * organisations, a cycle for every legal entity. Idempotent. The cycle below is an INVENTED demo
 * value (a period from the 26th to the 25th, sign-off due five days after it ends, reminders
 * three days, one day and on the day before the cut-off): a company enters its own.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:period-close:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export const DEMO_CYCLE = {
  effectiveFrom: '2026-01-26',
  startDay: 26,
  cutOffDays: 5,
  reminderDays: [3, 1, 0],
} as const;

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

export async function seedPeriodClose(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; cycles: number }> {
  registerPeriodCloseModule();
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
  for (const workflow of WORKFLOWS) {
    const id = demoId(`workflow:${workflow.entityType}:v1`);
    const [existing] = await db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (existing) continue;
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: workflow.entityType,
        name: workflow.name,
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: workflow.fallbackRoleKey,
        steps: workflow.steps,
      },
      { id },
    );
  }
  await ensurePeriodClosePacks(db, orgId, { withDemoValues: options.demoData !== false });
  if (options.demoData === false) return { permissions, cycles: 0 };

  let cycles = 0;
  const entities = await db
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.active, true)));
  for (const entity of entities) {
    const inserted = await db
      .insert(periodCloseSettings)
      .values({
        id: demoId(`cycle:${entity.id}`),
        orgId,
        legalEntityId: entity.id,
        ...DEMO_CYCLE,
        reminderDays: [...DEMO_CYCLE.reminderDays],
      })
      .onConflictDoNothing()
      .returning({ id: periodCloseSettings.id });
    cycles += inserted.length;
  }
  return { permissions, cycles };
}
