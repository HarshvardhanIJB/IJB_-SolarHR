import { createHash } from 'node:crypto';
import { and, eq, isNull } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  expenseLedgerMappings,
  rolePermissions,
  roles,
  sequenceFormats,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import {
  ACTUALS_ENTITY,
  ADVANCE_LEDGER_KEY,
  ALLOWANCE_LEDGER_KEY,
  SEQUENCE_KIND,
  TRIP_ENTITY,
} from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerTravelModule } from './register';
import { ensureTravelPacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-42): permissions on the starter roles, the approval
 * workflow of a trip (reporting manager, then HR when a choice is above the entitlement, as data), the
 * number format of trip serials and the travel policy pack with invented demo values. Idempotent.
 * Nothing here is a real company's policy. (The `FARE` expense category the actuals use belongs to the
 * expenses demo data.)
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:travel:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function seedTravel(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number }> {
  registerTravelModule();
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

  const workflowId = demoId(`workflow:${TRIP_ENTITY}:v1`);
  const [existing] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, workflowId)));
  if (!existing) {
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: TRIP_ENTITY,
        name: 'Trip request (reporting manager, HR when above the entitlement)',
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
          {
            name: 'HR exception approval',
            approver: { kind: 'role', ref: 'hr_admin' },
            conditions: [{ fact: 'hasException', op: 'eq', value: true }],
            slaHours: 48,
          },
        ],
      } as Parameters<typeof insertWorkflowVersion>[2],
      { id: workflowId },
    );
  }

  // Actuals that are not what was approved go back to the reporting manager.
  const actualsId = demoId(`workflow:${ACTUALS_ENTITY}:v1`);
  const [actuals] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, actualsId)));
  if (!actuals) {
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: ACTUALS_ENTITY,
        name: 'Trip actuals not as approved (reporting manager)',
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
      { id: actualsId },
    );
  }

  // Trip serials: e.g. DHE-TRP-26-27-00001, gapless per legal entity and financial year.
  const [format] = await db
    .select({ id: sequenceFormats.id })
    .from(sequenceFormats)
    .where(
      and(
        eq(sequenceFormats.orgId, orgId),
        eq(sequenceFormats.kind, SEQUENCE_KIND),
        isNull(sequenceFormats.legalEntityId),
      ),
    );
  if (!format) {
    await db.insert(sequenceFormats).values({
      orgId,
      legalEntityId: null,
      kind: SEQUENCE_KIND,
      template: '{ENTITY}-TRP-{FY_SHORT}-{SEQ:5}',
      reset: 'yearly',
      yearStartMonth: 4,
    });
  }

  if (options.demoData !== false) {
    // Invented ledger names for what only a trip posts to; the categories' ledgers are the expense demo data.
    for (const [key, ledger] of [
      [ADVANCE_LEDGER_KEY, 'Advances to Staff (Demo)'],
      [ALLOWANCE_LEDGER_KEY, 'Travelling - Daily Allowance (Demo)'],
    ] as const) {
      await db
        .insert(expenseLedgerMappings)
        .values({
          id: demoId(`mapping:${key}`),
          orgId,
          mappingKey: key,
          ledger,
          effectiveFrom: '2026-04-01',
        })
        .onConflictDoNothing();
    }
  }

  await ensureTravelPacks(db, orgId, { withDemoValues: options.demoData !== false });
  return { permissions };
}
