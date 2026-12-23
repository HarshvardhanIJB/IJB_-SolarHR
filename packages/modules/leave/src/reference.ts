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
  SUPPORTING_DOCUMENT_TYPE,
} from './constants';
import { ROLE_GRANTS } from './permissions';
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
const WORKFLOWS: { entityType: string; name: string; step: Step }[] = [
  {
    entityType: CANCELLATION_ENTITY,
    name: 'End leave early (reporting manager)',
    step: {
      name: 'Reporting manager',
      approver: { kind: 'resolver', ref: 'reporting_manager' },
      fallback: 'hr_admin',
    },
  },
  {
    entityType: ADJUSTMENT_ENTITY,
    name: 'Leave balance adjustment (HR)',
    step: { name: 'HR approval', approver: { kind: 'role', ref: 'hr_admin' }, fallback: 'admin' },
  },
  {
    entityType: CALENDAR_ENTITY,
    name: 'Holiday calendar publishing (HR)',
    step: { name: 'HR approval', approver: { kind: 'role', ref: 'hr_admin' }, fallback: 'admin' },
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
      fallbackRoleKey: workflow.step.fallback,
      steps: [
        {
          name: workflow.step.name,
          approver: workflow.step.approver,
          slaHours: 48,
          escalateAfterHours: 48,
          escalateTo: { kind: 'role', ref: 'hr_admin' },
        },
      ],
    });
  }
  await documentTypeOnce(
    ctx,
    `leave:document-type:${SUPPORTING_DOCUMENT_TYPE}`,
    SUPPORTING_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: SUPPORTING_DOCUMENT_TYPE,
          name: 'Leave supporting document',
          allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png'],
          maxSizeBytes: 5 * 1024 * 1024,
          sensitive: false,
          readPermission: 'leave.request.read',
        });
      }),
  );
  await packsReference(ctx, 'leave', LEAVE_PACKS);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'leave',
  register: registerLeaveModule,
  apply: async (ctx) => {
    await applyLeaveReference(ctx);
  },
});
