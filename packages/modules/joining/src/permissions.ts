import { definePermissions, defineTemplateKey } from '@solarhr/core';

/**
 * Permissions of the joining module (WP-18). Granted to the starter roles by `reference.ts`. A task
 * owner needs none to see and finish their own tasks, and a joiner none to read their welcome page
 * and sign their policies: they reach those because they own them, checked by the services under
 * their own session.
 */
export const joiningPermissions = definePermissions({
  'joining.record.read':
    'See the joiners in scope: who joins when, what is outstanding and on whom',
  'joining.record.manage':
    'Reassign tasks, postpone a joining, mark that someone did not join, assign a buddy, record the joining report and prepare a conversion',
  'joining.conversion.approve':
    'Approve the conversion of a joiner into an employee (the person who prepared it never can)',
  'joining.policy.read': 'See who has signed which policy',
  'joining.policy.manage': 'Edit the policy library and ask people to acknowledge a policy',
  'joining.settings.manage':
    'Edit task templates, welcome plans and the numbers of joining and probation',
  'joining.probation.read': 'See the probation tracker for the people in scope',
  'joining.probation.review': 'Record a probation review and recommendation for people in scope',
  'joining.probation.decide':
    'Decide a probation recommendation: confirm, extend or not confirm (never one the same person recorded)',
});
export type JoiningPermission = keyof typeof joiningPermissions;
export const p = joiningPermissions;

/** Audit entity types. */
export const AUDIT = {
  record: 'joining.record',
  task: 'joining.task',
  report: 'joining.report',
  conversion: 'joining.conversion',
  policy: 'joining.policy',
  acknowledgement: 'joining.acknowledgement',
  probation: 'joining.probation',
  settings: 'joining.settings',
} as const;

/** Approval entity types. */
export const CONVERSION_APPROVAL = 'joining.conversion';
export const PROBATION_APPROVAL = 'joining.probation_decision';

/** The document owner type of everything made for a person here (copies, reports, letters). */
export const PERSON_OWNER_TYPE = 'joining.person';

export const DOCUMENT_TYPES = {
  policy: 'joining_policy',
  copy: 'joining_acknowledgement',
  report: 'joining_report',
  letter: 'joining_letter',
} as const;

/** Core templates: two undertakings made with the person's details, and the two probation letters. */
export const TEMPLATES = {
  confidentiality: defineTemplateKey('document', 'joining_undertaking_confidentiality'),
  conflict: defineTemplateKey('document', 'joining_undertaking_conflict'),
  confirmationLetter: defineTemplateKey('document', 'joining_confirmation_letter'),
  extensionLetter: defineTemplateKey('document', 'joining_extension_letter'),
} as const;

/** The starter role every new employee's login gets. */
export const STARTER_EMPLOYEE_ROLE = 'employee';

/** Roles the seed adds for the owners of tasks that are not HR (demo values; a company renames them). */
export const TASK_ROLES = [
  { key: 'it_support', name: 'IT support' },
  { key: 'office_admin', name: 'Office administration' },
] as const;

export type RoleGrant = string | [string, 'team' | 'self'];

/** Permission keys the seed grants to each starter role (a pair narrows it to one scope). */
export const ROLE_GRANTS: Record<string, RoleGrant[]> = {
  admin: ['joining.*'],
  // Onboarding's rights for a joiner's forms, granted here, where these two roles are made.
  it_support: ['onboarding.kit.sign_it', 'onboarding.kit.sign_named'],
  office_admin: ['onboarding.kit.sign_named'],
  hr_admin: [
    'joining.record.read',
    'joining.record.manage',
    'joining.conversion.approve',
    'joining.policy.read',
    'joining.policy.manage',
    'joining.settings.manage',
    'joining.probation.read',
    'joining.probation.review',
    'joining.probation.decide',
  ],
  hr_executive: [
    'joining.record.read',
    'joining.record.manage',
    'joining.policy.read',
    'joining.policy.manage',
    'joining.probation.read',
    'joining.probation.review',
  ],
  hiring_manager: [
    ['joining.probation.read', 'team'],
    ['joining.probation.review', 'team'],
  ],
};
