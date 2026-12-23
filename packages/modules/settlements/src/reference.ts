import {
  documentTypeOnce,
  defineReferenceData,
  grantOnce,
  systemActor,
  withScope,
  workflowOnce,
  type ReferenceContext,
} from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { packsReference } from '@solarhr/module-rules';
import {
  APPROVE_ENTITY,
  BONUS_ENTITY,
  BONUS_REGISTER_DOC_TYPE,
  REGISTER_FILE_ACCESS,
  STATEMENT_DOC_TYPE,
  STATEMENT_FILE_ACCESS,
  VERIFY_ENTITY,
} from './constants';
import { SETTLEMENT_PACKS } from './packs';
import { ROLE_GRANTS } from './permissions';
import { registerSettlementsModule } from './register';

/*
 * Settlements' reference data (WP-37), applied once per organisation: grants on the starter roles,
 * the three approval workflows (one step each, held as data), the statement and bonus register
 * document types (read only through this module) and the settlement policy pack (its shape only).
 * The policy's values are the company's own: a real site enters them; the demo seed adds an
 * invented version.
 */

const WORKFLOWS = [
  {
    entityType: VERIFY_ENTITY,
    name: 'Final settlement verification (payroll team)',
    fallbackRoleKey: 'hr_admin',
    approver: { kind: 'role' as const, ref: 'payroll' },
  },
  {
    entityType: APPROVE_ENTITY,
    name: 'Final settlement approval (HR administrator)',
    fallbackRoleKey: 'admin',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
  },
  {
    entityType: BONUS_ENTITY,
    name: 'Statutory bonus run approval (HR administrator)',
    fallbackRoleKey: 'admin',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
  },
];

const MB = 1024 * 1024;

const DOCUMENT_TYPES = [
  {
    key: STATEMENT_DOC_TYPE,
    name: 'Full and final settlement statement',
    allowedMediaTypes: ['application/pdf'],
    readPermission: STATEMENT_FILE_ACCESS,
  },
  {
    key: BONUS_REGISTER_DOC_TYPE,
    name: 'Bonus register',
    allowedMediaTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    readPermission: REGISTER_FILE_ACCESS,
  },
];

/** Returns how many role permissions were added. */
export async function applySettlementsReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'settlements', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'settlements', `settlements:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: workflow.fallbackRoleKey,
      steps: [
        {
          name: workflow.name.replace(/ \(.*\)$/, ''),
          approver: workflow.approver,
          slaHours: 24,
          escalateAfterHours: 24,
          escalateTo: { kind: 'role' as const, ref: 'admin' },
        },
      ],
    });
  }
  for (const type of DOCUMENT_TYPES) {
    await documentTypeOnce(ctx, `settlements:document-type:${type.key}`, type.key, () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: type.key,
          name: type.name,
          allowedMediaTypes: type.allowedMediaTypes,
          maxSizeBytes: 10 * MB,
          sensitive: true,
          readPermission: type.readPermission,
          retentionDays: 8 * 365,
        });
      }),
    );
  }
  await packsReference(ctx, 'settlements', SETTLEMENT_PACKS);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'settlements',
  register: registerSettlementsModule,
  apply: async (ctx) => {
    await applySettlementsReference(ctx);
  },
});
