import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the attendance module (WP-20). Seeded onto the starter roles by
 * `seed.ts` (this module never edits core's seed). Policy values are edited as rule-pack drafts in
 * the rules studio (`rules.version.manage`), not here.
 */
export const attendancePermissions = definePermissions({
  'attendance.punch.self': 'Punch in and out for yourself',
  'attendance.record.read': 'View daily attendance records in scope (own, team or wider)',
  'attendance.regularisation.request': 'Ask for a correction to your own attendance',
  'attendance.regularisation.read': 'See attendance correction requests in scope',
  'attendance.holiday_work.read': 'See holiday and weekly-off work claims in scope',
  'attendance.holiday_work.export':
    'Export approved holiday-work claims for the leave and payroll packages',
  'attendance.roster.read': 'View shifts, weekly-off patterns and rosters',
  'attendance.roster.manage': 'Define shifts and weekly-off patterns and assign rosters',
  'attendance.location.manage':
    'Set the boundary of work locations for the location check, and how long positions are kept',
  'attendance.location.view':
    'See where people punched and checked in, in scope (every view of someone else is audited)',
  'attendance.selfie.view': 'View punch selfies in scope (every view is audited)',
  'attendance.duty.close':
    'Close an extra-work request that was sent back and not asked again, in scope',
  'attendance.record.recompute': 'Recompute attendance days after an input changed',
  'attendance.policy.read': 'View the attendance policy by grade',
  'attendance.code.manage': 'Set the codes and names that attendance days are shown with',
  'attendance.late.read': 'See late arrivals and the deductions they would cost, in scope',
  'attendance.late.decide': 'Confirm or set aside a deduction for late arrivals, in scope',
  'attendance.late.reverse': 'Give back a confirmed deduction for late arrivals',
  // Biometric devices (WP-63a).
  'attendance.device.read':
    'See biometric devices, whom their user ids stand for and their imports',
  'attendance.device.manage': 'Add and change biometric devices and match their user ids',
  'attendance.device.import': 'Bring a device’s attendance log in as punches',
});
export type AttendancePermission = keyof typeof attendancePermissions;
const p = attendancePermissions;

/** Permission keys reference.ts grants to each starter role ([key, scopeLimit] caps the scope). */
export const ROLE_GRANTS: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['attendance.*'],
  hr_admin: [
    ...Object.keys(p).filter((k) => k !== 'attendance.punch.self'),
    'rules.pack.read',
    'rules.version.manage',
  ],
  hr_executive: [
    'attendance.record.read',
    'attendance.regularisation.read',
    'attendance.holiday_work.read',
    'attendance.roster.read',
    'attendance.policy.read',
    'attendance.late.read',
    'attendance.location.view',
    // Biometric devices (WP-63a): HR administrators get all three through their filter.
    'attendance.device.read',
    'attendance.device.import',
  ],
  payroll: [
    'attendance.record.read',
    'attendance.holiday_work.read',
    'attendance.holiday_work.export',
    'attendance.policy.read',
    'attendance.late.read',
  ],
  director: [
    'attendance.record.read',
    'attendance.regularisation.read',
    'attendance.holiday_work.read',
    'attendance.policy.read',
    'attendance.late.read',
  ],
  hiring_manager: [
    ['attendance.record.read', 'team'],
    ['attendance.regularisation.read', 'team'],
    ['attendance.holiday_work.read', 'team'],
    'attendance.roster.read',
    'attendance.policy.read',
    ['attendance.late.read', 'team'],
    ['attendance.late.decide', 'team'],
    ['attendance.location.view', 'team'],
  ],
  interviewer: [
    'attendance.punch.self',
    ['attendance.record.read', 'self'],
    'attendance.regularisation.request',
    ['attendance.regularisation.read', 'self'],
    ['attendance.holiday_work.read', 'self'],
  ],
  employee: [
    'attendance.punch.self',
    ['attendance.record.read', 'self'],
    'attendance.regularisation.request',
    ['attendance.regularisation.read', 'self'],
    ['attendance.holiday_work.read', 'self'],
  ],
};
// Everyone who punches can also see the policy that rules their own day.
for (const key of ['hiring_manager', 'hr_admin', 'hr_executive', 'payroll', 'director']) {
  const list = ROLE_GRANTS[key]!;
  for (const own of ['attendance.punch.self', 'attendance.regularisation.request']) {
    if (!list.includes(own)) list.push(own);
  }
}
