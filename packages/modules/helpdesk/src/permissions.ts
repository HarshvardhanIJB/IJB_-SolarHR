import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the helpdesk module (WP-53). Seeded onto the starter roles by `seed.ts`.
 * A permission only opens a procedure. Who may read a confidential matter is never a permission:
 * the database decides it, by being a party or a current member of the committee.
 */
export const helpdeskPermissions = definePermissions({
  'helpdesk.case.raise': 'Ask HR a question or raise a help case',
  'helpdesk.case.read': 'Read your own help cases',
  'helpdesk.case.work': 'Work the help queue: answer, reassign, resolve and write internal notes',
  'helpdesk.category.manage': 'Set up help categories, owner groups and response-time targets',
  'helpdesk.faq.read': 'Read the FAQ',
  'helpdesk.faq.manage': 'Write and publish FAQ articles',
  'confidential.case.raise': 'Raise a grievance or a complaint to a committee',
  'confidential.case.read':
    'Open the confidential area: the matters you are a party to or a committee member of',
  'confidential.committee.manage': 'Propose a change to who sits on a committee',
});
export type HelpdeskPermission = keyof typeof helpdeskPermissions;

const EVERYONE = [
  'helpdesk.case.raise',
  'helpdesk.case.read',
  'helpdesk.faq.read',
  'confidential.case.raise',
  'confidential.case.read',
] as const;

const DESK = ['helpdesk.case.work', 'helpdesk.faq.manage'] as const;

/** Permission keys the seed grants to each starter role. */
export const ROLE_GRANTS: Record<string, readonly string[]> = {
  // The administrator may propose who sits on a committee, and asks HR or complains like anyone.
  // Holding `confidential.case.read` opens the area, not any matter: the administrator is outside
  // every matter unless they are a party to it or sit on its committee.
  admin: [...EVERYONE, 'helpdesk.category.manage', 'confidential.committee.manage'],
  hr_admin: [...EVERYONE, ...DESK, 'helpdesk.category.manage'],
  hr_executive: [...EVERYONE, ...DESK],
  payroll: [...EVERYONE, 'helpdesk.case.work'],
  director: [...EVERYONE],
  hiring_manager: [...EVERYONE],
  interviewer: [...EVERYONE],
  employee: [...EVERYONE],
  // The external committee member: one permission and nothing else.
  external_member: ['confidential.case.read'],
};

/** The role an external committee member's login holds. */
export const EXTERNAL_ROLE_KEY = 'external_member';
