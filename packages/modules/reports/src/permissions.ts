import { definePermissions } from '@solarhr/core';

export const reportPermissions = definePermissions({
  'reports.report.read': 'Open reports; each report also needs the right to read its own records',
  'reports.report.export': 'Download a report as Excel or PDF (every download is recorded)',
  'reports.dashboard.hr': 'Open the HR dashboard',
  'reports.dashboard.director': "Open the director's dashboard",
  'reports.dashboard.manager': "Open the manager's dashboard (their team)",
  'reports.dashboard.payroll': 'Open the payroll dashboard',
  'reports.saved.manage': 'Build and save own reports and dashboards from the records one may read',
  'reports.saved.share': 'Share own saved reports and dashboards with roles or people',
  'reports.schedule.manage': 'Have a saved report delivered to oneself on a timetable',
});

const open = [
  'reports.report.read',
  'reports.report.export',
  'reports.saved.manage',
  'reports.schedule.manage',
];
/** Choosing who else is given a report is not a hiring manager's to do. */
const sharer = [...open, 'reports.saved.share'];

export const ROLE_GRANTS: Record<string, string[]> = {
  admin: [
    ...sharer,
    'reports.dashboard.hr',
    'reports.dashboard.director',
    'reports.dashboard.manager',
    'reports.dashboard.payroll',
  ],
  hr_admin: [...sharer, 'reports.dashboard.hr'],
  hr_executive: [...sharer, 'reports.dashboard.hr'],
  director: [...sharer, 'reports.dashboard.director'],
  payroll: [...sharer, 'reports.dashboard.payroll'],
  hiring_manager: [...open, 'reports.dashboard.manager'],
};
