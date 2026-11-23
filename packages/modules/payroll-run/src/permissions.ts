import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the payroll run (WP-33). Seeded onto the starter roles by `seed.ts`.
 * Seeing a person's pay figures is its own right (`payroll.result.read`): a user who can see that a
 * run exists, and its checks, does not see a figure unless this is also held.
 */
export const payrollRunPermissions = definePermissions({
  'payroll.group.read': 'View pay groups, their calendar and the payroll policy in force',
  'payroll.group.manage': 'Create pay groups and change their settings from a date',
  'payroll.run.read': 'View payroll runs, their stage and their pre-run checks (no pay figures)',
  'payroll.run.prepare':
    'Open a run, compute it, fix its gaps, exclude people and send it for checking',
  'payroll.run.verify': 'Cross-verify a run: look at the changes against last month and pass it on',
  'payroll.run.approve': 'Approve a verified run',
  'payroll.run.lock': 'Lock an approved run (it never changes after)',
  'payroll.run.pay': 'Record that a locked run has been paid',
  'payroll.result.read': 'See pay figures of a run: people, calculation sheets, variance, totals',
  'payroll.adjustment.read':
    'See one-off earnings and deductions given in runs (amounts need the result right)',
  'payroll.adjustment.request': 'Propose a one-off earning or deduction for a person in a run',
  'payroll.hold.read': 'See pay held in runs',
  'payroll.hold.request': 'Hold a person’s pay in a run, or release it',
  'payroll.catalogue.manage': 'Change the catalogue of one-off earnings and deductions',
});
export type PayrollRunPermission = keyof typeof payrollRunPermissions;
const p = payrollRunPermissions;

/** Permission keys the seed grants to each starter role. */
export const ROLE_GRANTS: Record<string, string[]> = {
  admin: ['payroll.*'],
  hr_admin: [
    'payroll.group.read',
    'payroll.group.manage',
    'payroll.run.read',
    'payroll.run.approve',
    'payroll.result.read',
    'payroll.adjustment.read',
    'payroll.hold.read',
    'payroll.catalogue.manage',
  ],
  hr_executive: [
    'payroll.group.read',
    'payroll.run.read',
    'payroll.adjustment.read',
    'payroll.hold.read',
  ],
  payroll: Object.keys(p).filter(
    (k) => !['payroll.run.approve', 'payroll.group.manage', 'payroll.catalogue.manage'].includes(k),
  ),
  director: [
    'payroll.group.read',
    'payroll.run.read',
    'payroll.run.approve',
    'payroll.result.read',
  ],
};
