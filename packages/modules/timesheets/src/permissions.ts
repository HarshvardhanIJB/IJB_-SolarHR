import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of timesheets (WP-23). Approving is not a permission: the approval engine
 * resolves the approvers of each week from its workflow (data).
 */
export const timesheetPermissions = definePermissions({
  'timesheets.week.submit': 'Fill in, submit and correct your own timesheet',
  'timesheets.week.read': 'See timesheets (own, team or wider)',
  'timesheets.report.read': 'See where the hours went: projects, utilisation and attendance trends',
  'timesheets.export.read': 'Download hours as a spreadsheet',
  'timesheets.project.read': 'See projects and who may log time to them',
  'timesheets.project.manage': 'Set up projects, their tasks and who may log time to them',
  'timesheets.settings.manage':
    'Choose who fills timesheets, the week, the daily maximum and reminders',
});
export type TimesheetPermission = keyof typeof timesheetPermissions;
const p = timesheetPermissions;

/** Permission keys granted to each starter role ([key, scopeLimit] caps the scope). */
export const ROLE_GRANTS: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['timesheets.*'],
  hr_admin: Object.keys(p),
  hr_executive: [
    'timesheets.week.read',
    'timesheets.report.read',
    'timesheets.export.read',
    'timesheets.project.read',
  ],
  director: [
    'timesheets.week.read',
    'timesheets.report.read',
    'timesheets.export.read',
    'timesheets.project.read',
  ],
  payroll: [['timesheets.week.read', 'self']],
  hiring_manager: [
    ['timesheets.week.read', 'team'],
    ['timesheets.report.read', 'team'],
    ['timesheets.export.read', 'team'],
    'timesheets.project.read',
  ],
  interviewer: [['timesheets.week.read', 'self']],
  employee: [['timesheets.week.read', 'self']],
};
// Anyone on staff may be asked to fill a timesheet (the setting says who).
for (const key of [
  'hr_admin',
  'hr_executive',
  'director',
  'payroll',
  'hiring_manager',
  'interviewer',
  'employee',
]) {
  ROLE_GRANTS[key]!.push(['timesheets.week.submit', 'self']);
}
