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
  ADJUSTMENT_ENTITY,
  CALENDAR_ENTITY,
  CANCELLATION_ENTITY,
  ENCASHMENT_ENTITY,
  FITNESS_DOCUMENT_TYPE,
  OVERRIDE_ENTITY,
  OVERRIDE_TWO_STEP_ENTITY,
  POSTING_ENTITY,
  SUPPORTING_DOCUMENT_TYPE,
  TWO_STEP_ENTITY,
  TYPE_CHANGE_ENTITY,
  YEAR_END_ENTITY,
  YEAR_START_ENTITY,
} from './constants';
import { ROLE_GRANTS } from './permissions';
import { ensureMaternityFigures } from './maternity';
import { LEAVE_PACKS } from './packs';
import { registerLeaveModule } from './register';

/*
 * Leave's reference data (WP-22), applied once per organisation: grants on the starter roles, the
 * workflows this module adds (the leave request workflow itself is core's), the supporting document
 * type and the leave policy pack (its shape only). Leave types and holiday calendars are the
 * company's own policy: a real site enters them; the demo seed adds invented ones.
 */

type Step = {
  name: string;
  approver: { kind: 'resolver' | 'role'; ref: string };
  fallback: string;
};
const hr = (name: string): Step => ({
  name,
  approver: { kind: 'role', ref: 'hr_admin' },
  fallback: 'admin',
});
const manager: Step = {
  name: 'Reporting manager',
  approver: { kind: 'resolver', ref: 'reporting_manager' },
  fallback: 'hr_admin',
};
const WORKFLOWS: { entityType: string; name: string; steps: Step[] }[] = [
  {
    entityType: CANCELLATION_ENTITY,
    name: 'End leave early (reporting manager)',
    steps: [manager],
  },
  {
    entityType: ADJUSTMENT_ENTITY,
    name: 'Leave balance adjustment (HR)',
    steps: [hr('HR approval')],
  },
  {
    entityType: CALENDAR_ENTITY,
    name: 'Holiday calendar publishing (HR)',
    steps: [hr('HR approval')],
  },
  {
    entityType: TWO_STEP_ENTITY,
    name: 'Leave with two approvals (manager, then HR)',
    steps: [manager, hr('HR approval')],
  },
  // An override keeps the route the request would have had, and adds its own approval.
  {
    entityType: OVERRIDE_ENTITY,
    name: 'Leave outside the rules (manager, then a second HR approver)',
    steps: [manager, hr('Second approver')],
  },
  {
    entityType: OVERRIDE_TWO_STEP_ENTITY,
    name: 'Leave outside the rules that takes two approvals (manager, HR, second approver)',
    steps: [manager, hr('HR approval'), hr('Second approver')],
  },
  {
    entityType: YEAR_END_ENTITY,
    name: 'Leave year end (a second approver)',
    steps: [hr('HR approval')],
  },
  {
    entityType: ENCASHMENT_ENTITY,
    name: 'Leave paid instead of taken (HR)',
    steps: [hr('HR approval')],
  },
  {
    entityType: TYPE_CHANGE_ENTITY,
    name: 'Leave rules that move balances or money (a second approver)',
    steps: [hr('Second approver')],
  },
  {
    entityType: POSTING_ENTITY,
    name: 'Posting away from base (a second approver)',
    steps: [hr('Second approver')],
  },
  {
    entityType: YEAR_START_ENTITY,
    name: 'Leave year change (a second approver)',
    steps: [hr('Second approver')],
  },
];

/** Returns how many role permissions were added. */
export async function applyLeaveReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'leave', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'leave', `leave:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: workflow.steps[workflow.steps.length - 1]!.fallback,
      steps: workflow.steps.map((step) => ({
        name: step.name,
        approver: step.approver,
        slaHours: 48,
        escalateAfterHours: 48,
        escalateTo: { kind: 'role' as const, ref: 'hr_admin' },
      })),
    });
  }
  const papers = [
    { key: SUPPORTING_DOCUMENT_TYPE, name: 'Leave supporting document' },
    { key: FITNESS_DOCUMENT_TYPE, name: 'Fitness certificate on return' },
  ];
  for (const paper of papers) {
    await documentTypeOnce(ctx, `leave:document-type:${paper.key}`, paper.key, () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          ...paper,
          allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png'],
          maxSizeBytes: 5 * 1024 * 1024,
          sensitive: false,
          readPermission: 'leave.request.read',
        });
      }),
    );
  }
  await packsReference(ctx, 'leave', LEAVE_PACKS);
  await ensureMaternityFigures(ctx.db, ctx.orgId);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'leave',
  register: registerLeaveModule,
  apply: async (ctx) => {
    await applyLeaveReference(ctx);
  },
});
