import { createHash } from 'node:crypto';
import { and, eq, isNull } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  expenseDimensions,
  expenseLedgerMappings,
  rolePermissions,
  roles,
  sequenceFormats,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import {
  BILL_DOCUMENT_TYPE,
  CLAIM_ENTITY,
  EMERGENCY_ENTITY,
  SEQUENCE_KIND,
  VOUCHER_DOCUMENT_TYPE,
} from './constants';
import {
  DEMO_CATEGORIES,
  DEMO_COST_CENTRES,
  DEMO_EFFECTIVE_FROM,
  DEMO_PROJECTS,
} from './demo-policy';
import { ROLE_GRANTS } from './permissions';
import { registerExpensesModule } from './register';
import { ensureExpensePacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-40): permissions on the starter roles, the approval
 * workflows (the regular cycle and the emergency fast track, as data), the document types for bills
 * and vouchers, the number format of claim serials, the expense policy pack with invented demo
 * values, and invented categories, projects, cost centres and ledger names. Idempotent. Nothing here
 * is a real company's policy.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:expenses:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

/** Invented ledger names of the demo company's accounts. */
export const DEMO_LEDGERS: Record<string, string> = {
  LOCAL_TRAVEL: 'Local Conveyance (Demo)',
  MEALS: 'Staff Meals (Demo)',
  LODGING: 'Travelling - Lodging (Demo)',
  FARE: 'Travelling - Fares (Demo)',
  FUEL: 'Vehicle Fuel (Demo)',
  COMMS: 'Telephone and Internet (Demo)',
  OFFICE: 'Office Expenses (Demo)',
  MEDICAL: 'Staff Medical Aid (Demo)',
  'credit:salary': 'Employee Reimbursements Payable (Demo)',
  'credit:bank_transfer': 'Demo Bank Current A/c',
  'credit:upi': 'Demo Bank Current A/c',
  'credit:cheque': 'Demo Bank Current A/c',
  'credit:cash': 'Cash in Hand (Demo)',
};

export async function seedExpenses(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; categories: number }> {
  registerExpensesModule();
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

  const steps = (list: Parameters<typeof insertWorkflowVersion>[2]['steps']) => list;
  const WORKFLOWS = [
    {
      entityType: CLAIM_ENTITY,
      name: 'Expense claim (manager, HR exception, finance and director by amount)',
      fallbackRoleKey: 'hr_admin',
      steps: steps([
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
        {
          name: 'Finance approval',
          approver: { kind: 'role', ref: 'payroll' },
          conditions: [{ fact: 'needsFinance', op: 'eq', value: true }],
          slaHours: 48,
        },
        {
          name: 'Director approval',
          approver: { kind: 'role', ref: 'director' },
          conditions: [{ fact: 'needsDirector', op: 'eq', value: true }],
          slaHours: 72,
        },
      ]),
    },
    {
      entityType: EMERGENCY_ENTITY,
      name: 'Emergency expense claim (fast track, HR)',
      fallbackRoleKey: 'admin',
      steps: steps([
        {
          name: 'Emergency approval (HR)',
          approver: { kind: 'role', ref: 'hr_admin' },
          slaHours: 4,
          escalateAfterHours: 4,
          escalateTo: { kind: 'role', ref: 'admin' },
        },
      ]),
    },
  ] as const;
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
        steps: [...workflow.steps],
      } as Parameters<typeof insertWorkflowVersion>[2],
      { id },
    );
  }

  await withScope(db, systemActor(orgId), async (s) => {
    for (const [key, name] of [
      [BILL_DOCUMENT_TYPE, 'Expense bill'],
      [VOUCHER_DOCUMENT_TYPE, 'Expense claim voucher'],
    ] as const) {
      await upsertDocumentType(s, {
        key,
        name,
        allowedMediaTypes:
          key === BILL_DOCUMENT_TYPE
            ? ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
            : ['application/pdf'],
        maxSizeBytes: 8 * 1024 * 1024,
        sensitive: false,
        readPermission: 'expenses.claim.read',
      });
    }
  });

  // Claim serials: e.g. DHE-EXP-26-27-00001, gapless per legal entity and financial year.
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
      template: '{ENTITY}-EXP-{FY_SHORT}-{SEQ:5}',
      reset: 'yearly',
      yearStartMonth: 4,
    });
  }

  let categories = 0;
  if (options.demoData !== false) {
    const dims = [
      ...DEMO_CATEGORIES.map((c) => ({
        kind: 'category',
        code: c.code,
        name: c.name,
        sortOrder: c.sortOrder,
      })),
      ...DEMO_PROJECTS.map((x) => ({ kind: 'project', ...x })),
      ...DEMO_COST_CENTRES.map((x) => ({ kind: 'cost_centre', ...x })),
    ];
    for (const d of dims) {
      const inserted = await db
        .insert(expenseDimensions)
        .values({
          id: demoId(`dimension:${d.kind}:${d.code}`),
          orgId,
          kind: d.kind,
          code: d.code,
          name: d.name,
          effectiveFrom: DEMO_EFFECTIVE_FROM,
          sortOrder: d.sortOrder,
        })
        .onConflictDoNothing()
        .returning({ id: expenseDimensions.id });
      if (d.kind === 'category') categories += inserted.length;
    }
    for (const [key, ledger] of Object.entries(DEMO_LEDGERS)) {
      await db
        .insert(expenseLedgerMappings)
        .values({
          id: demoId(`mapping:${key}`),
          orgId,
          mappingKey: key,
          ledger,
          effectiveFrom: DEMO_EFFECTIVE_FROM,
        })
        .onConflictDoNothing();
    }
  }
  await ensureExpensePacks(db, orgId, { withDemoValues: options.demoData !== false });
  return { permissions, categories };
}
