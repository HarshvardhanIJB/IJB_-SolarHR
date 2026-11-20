import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  attendanceShifts,
  attendanceWeekPatterns,
  roles,
  rolePermissions,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import {
  HOLIDAY_WORK_ENTITY,
  REGULARISATION_ENTITY,
  SELFIE_CONSENT_PURPOSE,
  SELFIE_DOCUMENT_TYPE,
} from './constants';
import { DEMO_EFFECTIVE_FROM } from './demo-policy';
import { ROLE_GRANTS } from './permissions';
import { registerAttendanceApprovals } from './register';
import { assignRoster, saveShift, savePattern } from './roster';
import { ensureAttendancePacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-20): permissions on the starter roles, the two
 * approval workflows, the selfie document type, the attendance policy pack with invented demo
 * values, a general day shift, a night shift, weekly-off patterns and a default roster. Idempotent.
 * Nothing here is a real company's policy.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:attendance:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

/** Demo shifts are made without recomputing days: the seed leaves no attendance records behind. */
const quiet = { recompute: false } as const;

const WORKFLOWS = [
  { entityType: REGULARISATION_ENTITY, name: 'Attendance correction (reporting manager)' },
  { entityType: HOLIDAY_WORK_ENTITY, name: 'Holiday work claim (reporting manager)' },
];

/** The wording a person agrees to before their first selfie punch. Shown and stored as the same text. */
export const SELFIE_CONSENT_TEXT =
  'I agree that a photo of my face is taken at the moment I punch, kept for the period set in the attendance policy, and viewed only by people who check attendance.';

export async function seedAttendance(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; shifts: number }> {
  registerAttendanceApprovals();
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
      },
      { id },
    );
  }

  await withScope(db, systemActor(orgId), async (s) => {
    await upsertDocumentType(s, {
      key: SELFIE_DOCUMENT_TYPE,
      name: 'Punch selfie',
      allowedMediaTypes: ['image/jpeg', 'image/png'],
      maxSizeBytes: 2 * 1024 * 1024,
      sensitive: true,
      readPermission: 'attendance.selfie.view',
      consentRequired: true,
      consentPurpose: SELFIE_CONSENT_PURPOSE,
      consentTextVersion: 'v1',
    });
  });

  await ensureAttendancePacks(db, orgId, { withDemoValues: options.demoData !== false });
  if (options.demoData === false) return { permissions, shifts: 0 };

  let shifts = 0;
  await withScope(db, systemActor(orgId), async (s) => {
    const have = new Set(
      (
        await s.tx
          .select({ code: attendanceShifts.code })
          .from(attendanceShifts)
          .where(eq(attendanceShifts.orgId, orgId))
      ).map((r) => r.code),
    );
    if (have.has('GEN')) return;
    const day = await saveShift(
      s,
      {
        code: 'GEN',
        name: 'General shift',
        effectiveFrom: DEMO_EFFECTIVE_FROM,
        startTime: '09:00',
        endTime: '18:00',
        breaks: [{ start: '13:00', end: '14:00', paid: false }],
      },
      quiet,
    );
    await saveShift(
      s,
      {
        code: 'NGT',
        name: 'Night shift',
        effectiveFrom: DEMO_EFFECTIVE_FROM,
        startTime: '22:00',
        endTime: '06:00',
        breaks: [],
      },
      quiet,
    );
    shifts = 2;
    const havePatterns = new Set(
      (
        await s.tx
          .select({ code: attendanceWeekPatterns.code })
          .from(attendanceWeekPatterns)
          .where(eq(attendanceWeekPatterns.orgId, orgId))
      ).map((r) => r.code),
    );
    let weekend: { id: string } | undefined;
    if (!havePatterns.has('SUN')) {
      await savePattern(
        s,
        {
          code: 'SUN',
          name: 'Sunday off',
          effectiveFrom: DEMO_EFFECTIVE_FROM,
          offDays: [{ weekday: 0, weeks: null }],
        },
        quiet,
      );
      weekend = await savePattern(
        s,
        {
          code: 'SAT24',
          name: 'Sunday and 2nd and 4th Saturday off',
          effectiveFrom: DEMO_EFFECTIVE_FROM,
          offDays: [
            { weekday: 0, weeks: null },
            { weekday: 6, weeks: [2, 4] },
          ],
        },
        quiet,
      );
    }
    if (weekend) {
      await assignRoster(
        s,
        {
          targetType: 'default',
          targetId: null,
          shiftId: day.id,
          weekPatternId: weekend.id,
          effectiveFrom: DEMO_EFFECTIVE_FROM,
        },
        quiet,
      );
    }
  });
  return { permissions, shifts };
}
