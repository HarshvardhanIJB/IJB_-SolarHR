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
  'reports.saved.share',
  'reports.schedule.manage',
];

export const ROLE_GRANTS: Record<string, string[]> = {
  admin: [
    ...open,
    'reports.dashboard.hr',
    'reports.dashboard.director',
    'reports.dashboard.manager',
    'reports.dashboard.payroll',
  ],
  hr_admin: [...open, 'reports.dashboard.hr'],
  hr_executive: [...open, 'reports.dashboard.hr'],
  director: [...open, 'reports.dashboard.director'],
  payroll: [...open, 'reports.dashboard.payroll'],
  hiring_manager: [...open, 'reports.dashboard.manager'],
};
