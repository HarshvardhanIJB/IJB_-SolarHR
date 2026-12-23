import { definePermissions, defineTemplateKey } from '@solarhr/core';

/**
 * Permission catalogue of incentives (WP-44), seeded onto the starter roles by `seed.ts`. Verifying and
 * approving a cycle are permissions and also separate people: the approval engine and this module's
 * stage rules refuse the person who computed a cycle, one who acted on an earlier stage, and anyone
 * a cycle pays.
 */
export const incentivePermissions = definePermissions({
  'incentives.scheme.read': 'See incentive schemes and their versions in words',
  'incentives.scheme.manage': 'Define an incentive scheme and propose a new version of it',
  'incentives.input.read': 'See incentive inputs (what happened) of people in scope',
  'incentives.input.enter': 'Enter or upload incentive inputs, and void a wrong one',
  'incentives.cycle.read': 'See incentive cycles, their people and the working behind each amount',
  'incentives.cycle.prepare': 'Open a cycle, compute it and send it for verification',
  'incentives.cycle.verify': 'Verify a computed cycle, or send it back',
  'incentives.cycle.approve': 'Approve a verified cycle for payment, or send it back',
  'incentives.statement.own': 'See your own incentive statements',
  'incentives.team.read': 'See the incentives of the people in your team',
  'incentives.due.claim':
    'Take over what a person is owed in incentives for a final settlement, so payroll no longer pays it',
  'incentives.due.read':
    'Read what a person has earned and not been paid, and what may be taken back (for a settlement)',
});
/** The statement's document template (declared for the reference-data checks). */
export const STATEMENT_TEMPLATE = defineTemplateKey('document', 'incentive_statement');

export type IncentivePermission = keyof typeof incentivePermissions;

type Grant = IncentivePermission | [IncentivePermission, 'team' | 'self'];

export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: Object.keys(incentivePermissions) as IncentivePermission[],
  hr_admin: [
    'incentives.scheme.read',
    'incentives.scheme.manage',
    'incentives.input.read',
    'incentives.input.enter',
    'incentives.cycle.read',
    'incentives.cycle.prepare',
    'incentives.cycle.approve',
    'incentives.due.read',
    'incentives.due.claim',
    'incentives.statement.own',
  ],
  hr_executive: [
    'incentives.scheme.read',
    'incentives.input.read',
    'incentives.input.enter',
    'incentives.cycle.read',
    'incentives.cycle.prepare',
    'incentives.statement.own',
  ],
  payroll: [
    'incentives.scheme.read',
    'incentives.input.read',
    'incentives.cycle.read',
    'incentives.cycle.verify',
    'incentives.due.read',
    'incentives.due.claim',
    'incentives.statement.own',
  ],
  director: [
    'incentives.scheme.read',
    'incentives.cycle.read',
    'incentives.cycle.approve',
    'incentives.statement.own',
    ['incentives.team.read', 'team'],
  ],
  hiring_manager: ['incentives.statement.own', ['incentives.team.read', 'team']],
  interviewer: ['incentives.statement.own'],
  employee: ['incentives.statement.own'],
};
