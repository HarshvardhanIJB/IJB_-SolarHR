import { and, eq } from '@solarhr/db/orm';
import { attendanceLocationSettings, documentTypes } from '@solarhr/db';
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
  CHECK_IN_PHOTO_DOCUMENT_TYPE,
  CHECK_IN_PHOTO_SEALED,
  DUTY_REQUEST_ENTITY,
  HOLIDAY_WORK_ENTITY,
  LOCATION_RETENTION_ENTITY,
  REGULARISATION_ENTITY,
  SELFIE_CONSENT_PURPOSE,
  SELFIE_DOCUMENT_TYPE,
  SELFIE_SEALED,
} from './constants';
import { DEVICE_RULE_APPROVAL } from './device-settings';
import { DEVICE_IMPORT_APPROVAL } from './devices';
import { ATTENDANCE_PACKS } from './packs';
import { ROLE_GRANTS } from './permissions';
import { registerAttendanceApprovals } from './register';

/*
 * Attendance's reference data (WP-20), applied once per organisation: grants on the starter roles,
 * the approval workflows, the selfie and check-in photo document types, how long positions are kept
 * and the attendance policy pack (its shape only). Shifts, weekly-off patterns, rosters and the policy's values are the company's own: a real
 * site enters them; the demo seed adds invented ones.
 */

/** Invented starting period for punch and check-in positions; the company sets its own. */
const DEFAULT_LOCATION_RETENTION_DAYS = 90;

const WORKFLOWS = [
  { entityType: REGULARISATION_ENTITY, name: 'Attendance correction (reporting manager)' },
  { entityType: HOLIDAY_WORK_ENTITY, name: 'Holiday work claim (reporting manager)' },
];

/** Approval before extra work: the manager, and HR as well for one raised after the work began. */
const DUTY_STEPS = [
  {
    name: 'Reporting manager',
    approver: { kind: 'resolver' as const, ref: 'reporting_manager' },
    slaHours: 24,
    escalateAfterHours: 24,
    escalateTo: { kind: 'role' as const, ref: 'hr_admin' },
  },
  {
    name: 'HR (asked or approved after the work began)',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
    conditions: [{ fact: 'late', op: 'eq' as const, value: true }],
    slaHours: 48,
  },
];

/** Returns how many role permissions were added. */
export async function applyAttendanceReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'attendance', ROLE_GRANTS);
  await workflowOnce(ctx, 'attendance', `attendance:workflow:${DUTY_REQUEST_ENTITY}:v1`, {
    entityType: DUTY_REQUEST_ENTITY,
    name: 'Approval before extra work',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: DUTY_STEPS,
  });
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'attendance', `attendance:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'hr_admin',
      steps: [
        {
          name: 'Reporting manager',
          approver: { kind: 'resolver', ref: 'reporting_manager' },
          slaHours: 24,
          escalateAfterHours: 24,
          escalateTo: { kind: 'role', ref: 'hr_admin' },
        },
      ],
    });
  }
  await workflowOnce(ctx, 'attendance', `attendance:workflow:${LOCATION_RETENTION_ENTITY}:v1`, {
    entityType: LOCATION_RETENTION_ENTITY,
    name: 'Shorter location retention (a second HR administrator)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: [
      { name: 'HR administrator', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 },
    ],
  });
  await documentTypeOnce(
    ctx,
    `attendance:document-type:${SELFIE_DOCUMENT_TYPE}`,
    SELFIE_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: SELFIE_DOCUMENT_TYPE,
          name: 'Punch selfie',
          allowedMediaTypes: ['image/jpeg', 'image/png'],
          maxSizeBytes: 2 * 1024 * 1024,
          sensitive: true,
          readPermission: SELFIE_SEALED,
          consentRequired: true,
          consentPurpose: SELFIE_CONSENT_PURPOSE,
          consentTextVersion: 'v1',
        });
      }),
  );
  // A company set up before selfies were sealed: its type still lets core's lists and downloads
  // offer them. A read permission the company chose itself is left as it is.
  await ctx.once('attendance:change:0001-seal-punch-selfies', async () => {
    const [type] = await ctx.db
      .select()
      .from(documentTypes)
      .where(and(eq(documentTypes.orgId, ctx.orgId), eq(documentTypes.key, SELFIE_DOCUMENT_TYPE)));
    if (type?.readPermission !== 'attendance.selfie.view') return false;
    await withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
      // Through the service, so the change of access is audited.
      await upsertDocumentType(s, {
        key: type.key,
        name: type.name,
        allowedMediaTypes: type.allowedMediaTypes,
        maxSizeBytes: type.maxSizeBytes,
        readPermission: SELFIE_SEALED,
      });
    });
    return true;
  });
  await documentTypeOnce(
    ctx,
    `attendance:document-type:${CHECK_IN_PHOTO_DOCUMENT_TYPE}`,
    CHECK_IN_PHOTO_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: CHECK_IN_PHOTO_DOCUMENT_TYPE,
          name: 'Check-in photo',
          allowedMediaTypes: ['image/jpeg'],
          maxSizeBytes: 2 * 1024 * 1024,
          sensitive: true,
          readPermission: CHECK_IN_PHOTO_SEALED,
        });
      }),
  );
  await ctx.once('attendance:location-settings', async () => {
    const [have] = await ctx.db
      .select({ id: attendanceLocationSettings.id })
      .from(attendanceLocationSettings)
      .where(eq(attendanceLocationSettings.orgId, ctx.orgId));
    if (have) return false;
    await ctx.db.insert(attendanceLocationSettings).values({
      id: ctx.id('attendance:location-settings'),
      orgId: ctx.orgId,
      retentionDays: DEFAULT_LOCATION_RETENTION_DAYS,
    });
    return true;
  });
  await packsReference(ctx, 'attendance', ATTENDANCE_PACKS);
  // Device reads that add to a day with punches or a decision wait for a second person (WP-63a).
  await workflowOnce(ctx, 'attendance', `attendance:workflow:${DEVICE_IMPORT_APPROVAL}:v1`, {
    entityType: DEVICE_IMPORT_APPROVAL,
    name: 'Confirm device reads (a second HR administrator)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: [
      { name: 'HR administrator', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 },
    ],
  });
  await workflowOnce(ctx, 'attendance', `attendance:workflow:${DEVICE_RULE_APPROVAL}:v1`, {
    entityType: DEVICE_RULE_APPROVAL,
    name: 'Change who confirms device reads (a second HR administrator)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: [
      { name: 'HR administrator', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 },
    ],
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'attendance',
  register: registerAttendanceApprovals,
  apply: async (ctx) => {
    await applyAttendanceReference(ctx);
  },
});
