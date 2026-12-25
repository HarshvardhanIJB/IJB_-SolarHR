import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the statutory filings and calendar (WP-36). Return files hold full
 * identifiers and wages, so making them and downloading them are rights of their own. Recording that
 * a filing was filed or paid and confirming that record are separate rights held by different people.
 */
export const statutoryPermissions = definePermissions({
  'statutory.calendar.read': 'See the compliance calendar: what is due, by whom, and its status',
  'statutory.filing.read': 'Open a filing: its members, amounts, problems and challan trail',
  'statutory.filing.prepare':
    'Gather a filing from locked payroll runs and store it (members, amounts, totals check)',
  'statutory.filing.generate':
    'Make the return file of a prepared filing (it holds full UAN or ESI numbers)',
  'statutory.filing.download': 'Download a return file that passed the file check',
  'statutory.challan.record':
    'Record that a filing was filed or paid, with the challan or acknowledgement',
  'statutory.challan.confirm': 'Confirm a challan record made by someone else',
  'statutory.register.read': 'Make and download the statutory registers',
  'statutory.settings.manage':
    'Change who owns an obligation, the reminder lead days, file layouts and register formats',
  'statutory.muster.read': 'Make, preview and download the company’s monthly muster',
  'statutory.muster_layout.manage': 'Change the columns, header and words of the company muster',
  'statutory.muster_note.write': 'Keep remarks and other free values against people in the muster',
});
export type StatutoryPermission = keyof typeof statutoryPermissions;

/** Permission keys the seed grants to each starter role. */
export const ROLE_GRANTS: Record<string, string[]> = {
  admin: ['statutory.*'],
  payroll: [
    'statutory.calendar.read',
    'statutory.filing.read',
    'statutory.filing.prepare',
    'statutory.filing.generate',
    'statutory.filing.download',
    'statutory.challan.record',
    'statutory.register.read',
    'people.statutory_id.read',
    'statutory.muster.read',
  ],
  hr_admin: [
    'statutory.calendar.read',
    'statutory.filing.read',
    'statutory.challan.confirm',
    'statutory.register.read',
    'statutory.settings.manage',
    'statutory.muster.read',
    'statutory.muster_layout.manage',
    'statutory.muster_note.write',
  ],
  hr_executive: ['statutory.muster.read', 'statutory.muster_note.write'],
  director: ['statutory.calendar.read'],
};
