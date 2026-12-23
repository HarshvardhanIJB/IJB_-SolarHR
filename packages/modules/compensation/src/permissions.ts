import { definePermissions, defineTemplateKey } from '@solarhr/core';

/**
 * Permission catalogue of the compensation module (WP-30). Granted to the starter roles by
 * `reference.ts` (this module never edits core's seed). Revealing a salary uses core's
 * `sensitive.salary.reveal`. Editing grade policy is a rule draft: `rules.version.manage`.
 */
export const compensationPermissions = definePermissions({
  'compensation.component.read': 'View the salary component library',
  'compensation.component.manage': 'Create and revise salary components',
  'compensation.structure.read': 'View salary structures, their versions and grade mapping',
  'compensation.structure.manage':
    'Design salary structures, submit versions for approval and map them to grades',
  'compensation.policy.read': 'View the grade policy matrix (bands, allowances, notice, limits)',
  'compensation.pay.read':
    'See pay assignments of employees in scope (amounts stay masked) with band position',
  'compensation.pay.manage': 'Propose a pay assignment or revision for employees in scope',
  'compensation.pay.import':
    'Upload the pay history of people from the company’s earlier records (committed only on a second person’s approval)',
  'compensation.contribution.read': 'See contribution settings (PF, ESI, PT, LWF) in scope',
  'compensation.contribution.manage': 'Propose changes to contribution settings in scope',
  'compensation.exception.read': 'See allowance exception requests in scope',
  'compensation.exception.manage': 'Request an allowance outside the grade entitlement',
  'compensation.revision.read':
    'See pay revisions, their band position and letters for people in scope',
  'compensation.revision.propose':
    'Propose a pay revision with an effective date for people in scope',
  'compensation.increment.read': 'See increment cycles and the proposals in scope',
  'compensation.increment.propose': 'Propose an increment for people in scope within an open cycle',
  'compensation.increment.manage': 'Open and close increment cycles and approve proposals in bulk',
  'compensation.payroll_input.read':
    'Read ready-made payroll input (salary structure and statutory settings) for payroll runs',
});
export type CompensationPermission = keyof typeof compensationPermissions;
const p = compensationPermissions;

/** Approval entity types. */
export const STRUCTURE_VERSION = 'compensation.structure_version';
export const GRADE_STRUCTURE = 'compensation.grade_structure';
export const PAY_ASSIGNMENT = 'compensation.pay_assignment';
export const CONTRIBUTION_SETTING = 'compensation.contribution_setting';
export const ALLOWANCE_EXCEPTION = 'compensation.allowance_exception';
export const INCREMENT_ITEM = 'compensation.increment_item';

/** Audit entity types. */
export const AUDIT = {
  component: 'compensation.component',
  structure: 'compensation.structure',
  gradeMap: 'compensation.grade_structure',
  pay: 'compensation.pay',
  contribution: 'compensation.contribution',
  exception: 'compensation.exception',
  revision: 'compensation.revision',
  cycle: 'compensation.increment_cycle',
  item: 'compensation.increment_item',
} as const;

/** Document type, template key and owner of the revision letter. */
export const REVISION_LETTER_DOCUMENT_TYPE = 'pay_revision_letter';
export const REVISION_LETTER_TEMPLATE = defineTemplateKey('document', 'pay_revision_letter');

/** Permission keys the reference data (reference.ts) grants to each starter role. */
export const ROLE_GRANTS: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['compensation.*'],
  hr_admin: [
    ...Object.keys(p),
    'sensitive.salary.reveal',
    'rules.pack.read',
    'rules.version.manage',
  ],
  hr_executive: Object.keys(p).filter(
    (k) => k !== 'compensation.payroll_input.read' && k !== 'compensation.increment.manage',
  ),
  payroll: [
    'compensation.component.read',
    'compensation.structure.read',
    'compensation.policy.read',
    'compensation.pay.read',
    'compensation.revision.read',
    'compensation.increment.read',
    'compensation.contribution.read',
    'compensation.contribution.manage',
    'compensation.exception.read',
    'compensation.payroll_input.read',
    'sensitive.salary.reveal',
  ],
  director: ['compensation.policy.read', 'compensation.increment.read'],
  hiring_manager: [
    'compensation.policy.read',
    ['compensation.increment.read', 'team'],
    ['compensation.increment.propose', 'team'],
  ],
};
