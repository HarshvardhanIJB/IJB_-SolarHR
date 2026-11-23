import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  legalEntities,
  payrollAdjustmentTypes,
  payrollPayGroupVersions,
  payrollPayGroups,
  rolePermissions,
  roles,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import { ADJUSTMENT_ENTITY, APPROVE_ENTITY, HOLD_ENTITY, VERIFY_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerPayrollRunModule } from './register';
import { ensurePayrollRunPacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-33): permissions on the starter roles, the four
 * approval workflows (each a one-step approval held as data), the payroll policy pack with invented
 * demo values, a small catalogue of one-off earnings and deductions and, for demo organisations, a
 * pay group per legal entity. Idempotent. Every value is INVENTED demo data; a company enters its own.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:payroll-run:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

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

/** The demo catalogue of one-off payments and deductions (invented). */
export const DEMO_ADJUSTMENT_TYPES = [
  {
    key: 'spot_award',
    label: 'Spot award',
    kind: 'earning',
    category: 'other_excluded',
    taxable: true,
  },
  {
    key: 'referral_bonus',
    label: 'Referral bonus',
    kind: 'earning',
    category: 'commission',
    taxable: true,
  },
  {
    key: 'attendance_award',
    label: 'Attendance award',
    kind: 'earning',
    category: 'other_allowances',
    taxable: true,
  },
  {
    key: 'advance_recovery',
    label: 'Salary advance recovery',
    kind: 'recovery',
    recoveryType: 'advance',
  },
  {
    key: 'damage_recovery',
    label: 'Recovery for damage',
    kind: 'deduction',
    recoveryType: 'penalty',
  },
] as const;

export async function seedPayrollRun(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; groups: number }> {
  registerPayrollRunModule();
  let permissions = 0;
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
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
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
        steps: [
          {
            name: workflow.name.replace(/ \(.*\)$/, ''),
            approver: workflow.approver,
            slaHours: 48,
            escalateAfterHours: 48,
            escalateTo: { kind: 'role' as const, ref: 'admin' },
          },
        ],
      },
      { id },
    );
  }
  await ensurePayrollRunPacks(db, orgId, { withDemoValues: options.demoData !== false });
  for (const type of DEMO_ADJUSTMENT_TYPES) {
    await db
      .insert(payrollAdjustmentTypes)
      .values({
        id: demoId(`adjustment-type:${type.key}`),
        orgId,
        key: type.key,
        label: type.label,
        kind: type.kind,
        category: 'category' in type ? type.category : null,
        taxable: 'taxable' in type ? type.taxable : true,
        recoveryType: 'recoveryType' in type ? type.recoveryType : null,
      })
      .onConflictDoNothing();
  }
  if (options.demoData === false) return { permissions, groups: 0 };

  // A pay group per legal entity: paid on the last day, reading the attendance period that ends in the month.
  let groups = 0;
  const entities = await db
    .select({ id: legalEntities.id, code: legalEntities.code, name: legalEntities.legalName })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.active, true)));
  for (const entity of entities) {
    const groupId = demoId(`group:${entity.id}`);
    const inserted = await db
      .insert(payrollPayGroups)
      .values({
        id: groupId,
        orgId,
        legalEntityId: entity.id,
        code: `${entity.code}-MONTHLY`.slice(0, 30),
        name: `${entity.name} monthly payroll`.slice(0, 120),
      })
      .onConflictDoNothing()
      .returning({ id: payrollPayGroups.id });
    if (inserted.length === 0) continue;
    groups += 1;
    await db.insert(payrollPayGroupVersions).values({
      id: demoId(`group-version:${entity.id}`),
      orgId,
      payGroupId: groupId,
      effectiveFrom: '2026-04-01',
      payDateKind: 'last_day',
      attendanceRule: 'period_ending_in_month',
    });
  }
  return { permissions, groups };
}
