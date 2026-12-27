import { and, eq, isNull } from '@solarhr/db/orm';
import { sequenceFormats } from '@solarhr/db';
import {
  documentTypeOnce,
  defineReferenceData,
  grantOnce,
  systemActor,
  withScope,
  workflowOnce,
  type ReferenceContext,
  type WorkflowInput,
} from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { packsReference } from '@solarhr/module-rules';
import {
  BILL_DOCUMENT_TYPE,
  CLAIM_ENTITY,
  EMERGENCY_ENTITY,
  SEQUENCE_KIND,
  VOUCHER_DOCUMENT_TYPE,
} from './constants';
import { EXPENSE_PACKS } from './packs';
import { ROLE_GRANTS } from './permissions';
import { READER_SWITCH_ENTITY } from './reader/switch';
import { registerExpensesModule } from './register';

/*
 * Expenses' reference data (WP-40), applied once per organisation: grants on the starter roles,
 * the approval workflows (the regular cycle and the emergency fast track, as data), the document
 * types for bills and vouchers, the number format of claim serials and the expense policy pack
 * (its shape only). Categories, projects, cost centres, ledger names and policy values are the
 * company's own: a real site enters them; the demo seed adds invented ones.
 */

const WORKFLOWS: WorkflowInput[] = [
  {
    entityType: CLAIM_ENTITY,
    name: 'Expense claim (manager, HR exception, finance and director by amount)',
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
    ],
  },
  {
    entityType: EMERGENCY_ENTITY,
    name: 'Emergency expense claim (fast track, HR)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [
      {
        name: 'Emergency approval (HR)',
        approver: { kind: 'role', ref: 'hr_admin' },
        slaHours: 4,
        escalateAfterHours: 4,
        escalateTo: { kind: 'role', ref: 'admin' },
      },
    ],
  },
];

/**
 * Switching bill reading on (row 41): an administrator decides; when the administrator asked, the
 * HR administrator is the fallback. Added to the list above by `applyExpensesReference`.
 */
const READER_SWITCH_WORKFLOW: WorkflowInput = {
  entityType: READER_SWITCH_ENTITY,
  name: 'Switching on the reading of bill photos',
  effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
  fallbackRoleKey: 'hr_admin',
  steps: [{ name: 'Administrator', approver: { kind: 'role', ref: 'admin' }, slaHours: 72 }],
};

const DOCUMENT_TYPES = [
  [BILL_DOCUMENT_TYPE, 'Expense bill'],
  [VOUCHER_DOCUMENT_TYPE, 'Expense claim voucher'],
] as const;

/** Returns how many role permissions were added. */
export async function applyExpensesReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'expenses', ROLE_GRANTS);
  for (const workflow of [...WORKFLOWS, READER_SWITCH_WORKFLOW]) {
    await workflowOnce(ctx, 'expenses', `expenses:workflow:${workflow.entityType}:v1`, workflow);
  }

  for (const [key, name] of DOCUMENT_TYPES) {
    await documentTypeOnce(ctx, `expenses:document-type:${key}`, key, () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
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
      }),
    );
  }

  // Claim serials: e.g. DHE-EXP-26-27-00001, gapless per legal entity and financial year.
  await ctx.once(`expenses:sequence-format:${SEQUENCE_KIND}`, async () => {
    const [format] = await ctx.db
      .select({ id: sequenceFormats.id })
      .from(sequenceFormats)
      .where(
        and(
          eq(sequenceFormats.orgId, ctx.orgId),
          eq(sequenceFormats.kind, SEQUENCE_KIND),
          isNull(sequenceFormats.legalEntityId),
        ),
      );
    if (format) return false;
    await ctx.db.insert(sequenceFormats).values({
      orgId: ctx.orgId,
      legalEntityId: null,
      kind: SEQUENCE_KIND,
      template: '{ENTITY}-EXP-{FY_SHORT}-{SEQ:5}',
      reset: 'yearly',
      yearStartMonth: 4,
    });
    return true;
  });

  await packsReference(ctx, 'expenses', EXPENSE_PACKS);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'expenses',
  register: registerExpensesModule,
  apply: async (ctx) => {
    await applyExpensesReference(ctx);
  },
});
