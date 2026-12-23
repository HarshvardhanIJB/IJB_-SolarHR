import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  legalEntities,
  payrollAdjustmentTypes,
  payrollPayGroupVersions,
  payrollPayGroups,
  type Database,
} from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyPayrollRunReference } from './reference';
import { registerPayrollRunModule } from './register';
import { ensurePayrollRunPacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-33): payroll run's reference data (./reference.ts,
 * with the demo's ids), then the payroll policy pack's invented demo version, a small invented
 * catalogue of one-off earnings and deductions and, for demo organisations, a pay group per legal
 * entity. Idempotent. Every value is INVENTED demo data; a company enters its own.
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
  const { ctx } = await createReferenceContext(db, orgId, 'payroll-run', { mode: 'demo' });
  const permissions = await applyPayrollRunReference(ctx);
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
