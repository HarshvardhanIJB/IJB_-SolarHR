import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the employee-records module (WP-12). Seeded onto the starter roles in
 * `packages/core/src/seed/people.ts`. Reveal permissions are core's `sensitive.<kind>.reveal`.
 */
export const peoplePermissions = definePermissions({
  'people.profile.read':
    'View the full employee record in scope (personal, contact, family, nominees, education, career)',
  'people.profile.basic.read':
    'View the reduced record in scope: name, title, department, grade, code, work email and manager. No identifiers, bank or family',
  'people.profile.manage': 'Edit personal, contact, family, nominee, education and experience data',
  'people.employment.manage':
    'Edit job facts (joining, type, confirmation, exit) and issue employee codes',
  'people.identifier.read': 'See statutory identifiers (masked) and their change history',
  'people.identifier.manage': 'Propose a change to Aadhaar, PAN, UAN or ESIC numbers',
  'people.bank.read': 'See bank accounts (masked) and their change history',
  'people.bank.manage': 'Propose a change to a salary bank account',
  'people.bank.payout.read':
    'Read the full salary account numbers of a set of people for a payout file (one audited call, with the reason)',
  'people.statutory_id.read':
    'Read the full UAN and ESI numbers of a set of people for a statutory return file (one audited call, with the reason)',
  'people.activity.read': 'See the activity (audit) log of an employee record',
  'people.import.manage':
    'Import and bulk-update employee master data, identifiers and bank details',
  'people.export.read': 'Export employee master data (sensitive columns stay masked)',
  'people.celebrations.read':
    'See birthdays (day and month only), work anniversaries and new joiners in scope',
});
export type PeoplePermission = keyof typeof peoplePermissions;

/** Approval entity types: a bank or identifier change is pending until a second person approves. */
export const IDENTIFIER_CHANGE = 'people.identifier_change';
export const BANK_CHANGE = 'people.bank_change';

/** Audit entity type of everything that happens to a person's record. */
export const PERSON_AUDIT = 'people.person';
