import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  leaveHolidayCalendarVersions,
  leaveHolidayCalendars,
  leaveHolidays,
  leaveTypeVersions,
  leaveTypes,
  roles,
  rolePermissions,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import {
  ADJUSTMENT_ENTITY,
  CALENDAR_ENTITY,
  CANCELLATION_ENTITY,
  SUPPORTING_DOCUMENT_TYPE,
} from './constants';
import { DEMO_EFFECTIVE_FROM, DEMO_LEAVE_TYPES } from './demo-policy';
import { ROLE_GRANTS } from './permissions';
import { registerLeaveModule } from './register';
import { ensureLeavePacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-22): permissions on the starter roles, the approval
 * workflows this module adds (the leave request workflow itself is seeded by core), the supporting
 * document type, invented leave types, the leave policy pack with invented demo values and one
 * published holiday calendar. Idempotent. Nothing here is a real company's policy.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:leave:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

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

/** Invented demo holidays of the demo calendar (2026): two fixed national dates, one invented company day, two optional. */
export const DEMO_HOLIDAYS = [
  { date: '2026-01-26', label: 'Republic Day', kind: 'fixed' },
  { date: '2026-08-15', label: 'Independence Day', kind: 'fixed' },
  { date: '2026-10-02', label: 'Gandhi Jayanti', kind: 'fixed' },
  { date: '2026-11-11', label: 'Demo Foundation Day', kind: 'fixed' },
  { date: '2026-12-25', label: 'Christmas Day', kind: 'fixed' },
  { date: '2026-11-20', label: 'Demo Regional Festival', kind: 'optional' },
  { date: '2026-12-04', label: 'Demo Harvest Day', kind: 'optional' },
] as const;

export async function seedLeave(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; types: number }> {
  registerLeaveModule();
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
      },
      { id },
    );
  }

  await withScope(db, systemActor(orgId), async (s) => {
    await upsertDocumentType(s, {
      key: SUPPORTING_DOCUMENT_TYPE,
      name: 'Leave supporting document',
      allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png'],
      maxSizeBytes: 5 * 1024 * 1024,
      sensitive: false,
      readPermission: 'leave.request.read',
    });
  });

  let types = 0;
  if (options.demoData !== false) {
    for (const demo of DEMO_LEAVE_TYPES) {
      const typeId = demoId(`type:${demo.code}`);
      const inserted = await db
        .insert(leaveTypes)
        .values({
          id: typeId,
          orgId,
          code: demo.code,
          name: demo.name,
          category: demo.category,
          sortOrder: demo.sortOrder,
        })
        .onConflictDoNothing()
        .returning({ id: leaveTypes.id });
      types += inserted.length;
      const [type] = await db
        .select({ id: leaveTypes.id })
        .from(leaveTypes)
        .where(and(eq(leaveTypes.orgId, orgId), eq(leaveTypes.code, demo.code)));
      const [haveVersion] = await db
        .select({ id: leaveTypeVersions.id })
        .from(leaveTypeVersions)
        .where(eq(leaveTypeVersions.leaveTypeId, type!.id));
      if (!haveVersion) {
        await db.insert(leaveTypeVersions).values({
          id: demoId(`type-version:${demo.code}:1`),
          orgId,
          leaveTypeId: type!.id,
          effectiveFrom: DEMO_EFFECTIVE_FROM,
          paid: demo.paid,
          halfDaysAllowed: demo.halfDaysAllowed,
          documentAfterDays: demo.documentAfterDays,
          accrues: demo.accrues,
          eligibleGender: demo.eligibleGender,
          eligibleEmploymentTypes: demo.eligibleEmploymentTypes,
        });
      }
    }
  }
  await ensureLeavePacks(db, orgId, { withDemoValues: options.demoData !== false });
  if (options.demoData === false) return { permissions, types };

  const calendarId = demoId('calendar:all:2026');
  await db
    .insert(leaveHolidayCalendars)
    .values({
      id: calendarId,
      orgId,
      year: 2026,
      name: 'Demo company holidays 2026',
      scopeType: 'all',
      scopeRef: null,
    })
    .onConflictDoNothing();
  const [calendar] = await db
    .select({ id: leaveHolidayCalendars.id })
    .from(leaveHolidayCalendars)
    .where(
      and(
        eq(leaveHolidayCalendars.orgId, orgId),
        eq(leaveHolidayCalendars.year, 2026),
        eq(leaveHolidayCalendars.scopeType, 'all'),
      ),
    );
  const versionId = demoId('calendar:all:2026:v1');
  const [haveVersion] = await db
    .select({ id: leaveHolidayCalendarVersions.id })
    .from(leaveHolidayCalendarVersions)
    .where(eq(leaveHolidayCalendarVersions.calendarId, calendar!.id));
  if (!haveVersion) {
    await db.insert(leaveHolidayCalendarVersions).values({
      id: versionId,
      orgId,
      calendarId: calendar!.id,
      versionNo: 1,
      status: 'draft',
    });
    await db
      .insert(leaveHolidays)
      .values(
        DEMO_HOLIDAYS.map((h) => ({
          orgId,
          versionId,
          date: h.date,
          label: h.label,
          kind: h.kind,
        })),
      );
    // The demo calendar is published as seeded data: it did not go through an approval.
    await db
      .update(leaveHolidayCalendarVersions)
      .set({ status: 'pending' })
      .where(eq(leaveHolidayCalendarVersions.id, versionId));
    await db
      .update(leaveHolidayCalendarVersions)
      .set({ status: 'published', publishedAt: new Date('2026-01-01T00:00:00+05:30') })
      .where(eq(leaveHolidayCalendarVersions.id, versionId));
  }
  return { permissions, types };
}
