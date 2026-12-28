import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of verification and period close (WP-21). Seeded onto the starter roles by
 * `seed.ts`. Policy values (overtime eligibility, minimums, rounding) are rule-pack drafts edited
 * in the rules studio, not here.
 */
export const periodClosePermissions = definePermissions({
  'period.cycle.read': 'View the attendance cycle (start day, cut-off, reminders)',
  'period.cycle.manage': 'Change the attendance cycle of a legal entity from a date',
  'period.period.read': 'View attendance periods, the whole verification line and pre-close checks',
  'period.verify.team': 'See and confirm the attendance of the people who report to you',
  'period.verify.line': 'See who has confirmed and who has not, across the whole line',
  'period.verify.behalf': 'Confirm a group on its manager’s behalf, with a reason',
  'period.close.prepare': 'Start verification, resolve absences and prepare a period close',
  'period.close.reopen': 'Ask for a closed period to be reopened',
  'period.snapshot.read': 'View the payable days of closed periods',
  'period.snapshot.use': 'Record that a payroll run used a period’s payable days',
  'period.overtime.read': 'See overtime in scope (own, team or wider)',
  'period.overtime.compute': 'Work out overtime for a period and send it for approval',
  'period.overtime.verify': 'Verify the overtime register of a period, in scope',
  'period.adjustment.read': 'See loss of pay found after a period closed',
  'period.adjustment.request': 'Raise loss of pay for a day in a closed period',
});
export type PeriodClosePermission = keyof typeof periodClosePermissions;
const p = periodClosePermissions;

/** Permission keys the seed grants to each starter role ([key, scopeLimit] caps the scope). */
export const ROLE_GRANTS: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['period.*'],
  hr_admin: Object.keys(p),
  hr_executive: [
    'period.cycle.read',
    'period.period.read',
    'period.verify.line',
    'period.overtime.read',
    'period.overtime.verify',
    'period.adjustment.read',
  ],
  payroll: [
    'period.cycle.read',
    'period.period.read',
    'period.snapshot.read',
    'period.snapshot.use',
    'period.overtime.read',
    'period.adjustment.read',
  ],
  director: [
    'period.cycle.read',
    'period.period.read',
    'period.verify.line',
    'period.overtime.read',
  ],
  hiring_manager: [
    'period.verify.team',
    ['period.overtime.read', 'team'],
    ['period.overtime.compute', 'team'],
  ],
  interviewer: [['period.overtime.read', 'self']],
  employee: [['period.overtime.read', 'self']],
};
