import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  incentiveSchemes,
  rolePermissions,
  roles,
  salaryComponents,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import type { RuleVersion } from '@solarhr/rules';
import { APPROVE_ENTITY, COUNTRY, VERIFY_ENTITY, packKeyOf } from './constants';
import { DEMO_EFFECTIVE_FROM, DEMO_SCHEMES, DEMO_SOURCE } from './demo-schemes';
import { schemePack } from './packs';
import { ROLE_GRANTS } from './permissions';
import { registerIncentivesModule } from './register';
import { seedStatementTemplate } from './seed-template';
import { specToValues } from './spec';

/*
 * The incentives module's data, in two functions. `seedIncentives` is reference data any installation
 * needs: permissions on the starter roles, the two approval routes, the statement template and the
 * salary component incentives are paid under. `seedIncentivesDemo` adds invented demo schemes (one of
 * each kind). Both are idempotent.
 */

export const demoIncentiveId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:incentives:${name}`).digest('hex');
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
    name: 'Incentive cycle verification (payroll team)',
    fallbackRoleKey: 'hr_admin',
    approver: { kind: 'role' as const, ref: 'payroll' },
  },
  {
    entityType: APPROVE_ENTITY,
    name: 'Incentive cycle approval (HR administrator)',
    fallbackRoleKey: 'admin',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
  },
];

/** The salary component incentives are paid under: its category (commission) decides what wage bases it joins. */
export const INCENTIVE_COMPONENT = {
  code: 'incentive',
  label: 'Incentive',
  category: 'commission',
} as const;

export async function seedIncentives(
  db: Database,
  orgId: string,
): Promise<{ permissions: number }> {
  registerIncentivesModule();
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
          id: demoIncentiveId(`role-permission:${roleKey}:${permission}`),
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
    const id = demoIncentiveId(`workflow:${workflow.entityType}:v1`);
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
  await db
    .insert(salaryComponents)
    .values({
      id: demoIncentiveId(`component:${INCENTIVE_COMPONENT.code}`),
      orgId,
      code: INCENTIVE_COMPONENT.code,
      revision: 1,
      label: INCENTIVE_COMPONENT.label,
      category: INCENTIVE_COMPONENT.category,
      formula: '₹0',
      paid: true,
      taxable: true,
      prorate: false,
      description:
        'Paid from an approved incentive cycle, as an earning of one payroll run. Its category decides which wage bases it joins.',
    })
    .onConflictDoNothing();
  await seedStatementTemplate(db, orgId);
  return { permissions };
}

/** Invented demo schemes, one of each kind, each with one approved version. Needs `seedIncentives` first. */
export async function seedIncentivesDemo(
  db: Database,
  orgId: string,
): Promise<{ schemes: number }> {
  registerIncentivesModule();
  let schemes = 0;
  await withScope(db, systemActor(orgId), async (s) => {
    const repo = ruleRepository(s);
    for (const demo of DEMO_SCHEMES) {
      const [have] = await s.tx
        .select({ id: incentiveSchemes.id })
        .from(incentiveSchemes)
        .where(and(eq(incentiveSchemes.orgId, orgId), eq(incentiveSchemes.code, demo.code)));
      if (have) continue;
      await repo.savePack(schemePack(demo.kind, demo.code, demo.name));
      const version: RuleVersion = {
        id: `${packKeyOf(demo.code)}:demo:1`,
        packKey: packKeyOf(demo.code),
        effectiveFrom: DEMO_EFFECTIVE_FROM,
        scope: { country: COUNTRY },
        status: 'approved',
        verified: false,
        source: DEMO_SOURCE,
        changeNote: 'Invented demo values.',
        values: specToValues(demo.kind, demo.spec),
      };
      // Seed data, so the rules studio's browser-test reset keeps it.
      await repo.saveVersionRow(version, { origin: 'seed' });
      await s.tx.insert(incentiveSchemes).values({
        id: demoIncentiveId(`scheme:${demo.code}`),
        orgId,
        code: demo.code,
        name: demo.name,
        kind: demo.kind,
        packKey: packKeyOf(demo.code),
        description: 'Demo scheme: the values are invented.',
      });
      schemes += 1;
    }
  });
  return { schemes };
}
