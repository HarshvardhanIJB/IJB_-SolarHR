import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the leave module (WP-22). Seeded onto the starter roles by `seed.ts`
 * (this module never edits core's seed). Policy values are edited as rule-pack drafts in the rules
 * studio (`rules.version.manage`), not here.
 */
export const leavePermissions = definePermissions({
  'leave.balance.read': 'View leave balances and how they were calculated (own, team or wider)',
  'leave.request.create': 'Apply for, cancel and extend your own leave',
  'leave.request.read': 'See leave requests, the team calendar and who is out in scope',
  'leave.holiday.read': 'See the published holiday calendars',
  'leave.holiday.manage': 'Draft, upload and submit holiday calendars for publishing',
  'leave.type.read': 'See leave types',
  'leave.type.manage': 'Create and change leave types',
  'leave.policy.read':
    'See the leave policy by grade and how it compares with the statutory minimum',
  'leave.adjustment.request': 'Ask for a manual change to a leave balance',
  'leave.adjustment.read': 'See balance adjustments in scope',
  'leave.accrual.run': 'Run leave accrual and the compensatory-off sync by hand',
  'leave.lop.read': 'See the loss-of-pay register in scope',
  'leave.lop.manage': 'Convert an absence to loss of pay and reverse loss of pay',
  'leave.opening.import':
    'Upload opening leave balances from the company’s earlier records (committed only on a second person’s approval)',
  'leave.export.read': 'Export leave taken and loss of pay for period close and payroll',
  'leave.settings.manage': 'Set the leave year, absence alerts and where people are based',
  'leave.request.override':
    'File leave that a rule refuses, with a reason (approved by a second person)',
  'leave.year_end.read': 'See the year-end proposals in scope',
  'leave.year_end.manage': 'Prepare and submit the year-end proposal (approved by a second person)',
  'leave.encashment.read': 'See leave paid instead of taken, in scope',
  'leave.encashment.request': 'Ask for your own leave to be paid instead of taken',
});
export type LeavePermission = keyof typeof leavePermissions;
const p = leavePermissions;

/** Permission keys the seed grants to each starter role ([key, scopeLimit] caps the scope). */
export const ROLE_GRANTS: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['leave.*'],
  hr_admin: [
    ...Object.keys(p).filter((k) => k !== 'leave.request.create'),
    'rules.pack.read',
    'rules.version.manage',
  ],
  hr_executive: [
    'leave.balance.read',
    'leave.request.read',
    'leave.holiday.read',
    'leave.holiday.manage',
    'leave.type.read',
    'leave.policy.read',
    'leave.adjustment.request',
    'leave.adjustment.read',
    'leave.lop.read',
    'leave.year_end.read',
    'leave.year_end.manage',
    'leave.encashment.read',
  ],
  payroll: [
    'leave.balance.read',
    'leave.request.read',
    'leave.holiday.read',
    'leave.type.read',
    'leave.policy.read',
    'leave.lop.read',
    'leave.export.read',
    'leave.encashment.read',
  ],
  director: [
    'leave.balance.read',
    'leave.request.read',
    'leave.holiday.read',
    'leave.type.read',
    'leave.policy.read',
    'leave.lop.read',
    'leave.year_end.read',
    'leave.encashment.read',
  ],
  hiring_manager: [
    ['leave.balance.read', 'team'],
    ['leave.request.read', 'team'],
    'leave.holiday.read',
    'leave.type.read',
    'leave.policy.read',
    ['leave.adjustment.read', 'team'],
    ['leave.lop.read', 'team'],
    ['leave.encashment.read', 'self'],
  ],
  interviewer: [
    ['leave.balance.read', 'self'],
    'leave.request.create',
    ['leave.request.read', 'self'],
    'leave.holiday.read',
    'leave.type.read',
    ['leave.encashment.read', 'self'],
  ],
  employee: [
    ['leave.balance.read', 'self'],
    'leave.request.create',
    ['leave.request.read', 'self'],
    'leave.holiday.read',
    'leave.type.read',
    ['leave.encashment.read', 'self'],
  ],
};
// Everyone who works can apply for their own leave, and ask for leave to be paid.
for (const key of ['hiring_manager', 'hr_admin', 'hr_executive', 'payroll', 'director']) {
  const list = ROLE_GRANTS[key]!;
  if (!list.includes('leave.request.create')) list.push('leave.request.create');
}
for (const key of Object.keys(ROLE_GRANTS)) {
  if (key !== 'admin' && key !== 'hr_admin') ROLE_GRANTS[key]!.push('leave.encashment.request');
}
