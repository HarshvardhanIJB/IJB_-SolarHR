import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of benefits and insurance (WP-45). The benefits administrator is whoever holds
 * `benefits.enrolment.read|manage` and the claim permissions: HR administrator, HR executive and (as
 * for every module) the administrator. A manager, a director and payroll hold none: payroll sees the
 * deduction on its run and nothing else. Approving is not a permission: the approval engine resolves
 * approvers from the workflow (data) and never the person who made the enrolment.
 */
export const benefitPermissions = definePermissions({
  'benefits.self.manage':
    'See your own insurance, enrol yourself and your family and record your claims',
  'benefits.policy.read': 'See insurance policies, their terms and premiums',
  'benefits.policy.manage': 'Create and change insurance policies and enrolment windows settings',
  'benefits.enrolment.read': 'See enrolments, members, dependants and insurance cards',
  'benefits.enrolment.manage':
    'Open enrolment windows, enrol someone, set member numbers and upload cards',
  'benefits.claim.read': 'See insurance claims',
  'benefits.claim.manage': 'Record insurance claims and their status',
  'benefits.insurer.export': 'Send the insurer lists of additions and deletions',
  'benefits.document.read': 'Open proofs of dependants and insurance cards',
});
export type BenefitPermission = keyof typeof benefitPermissions;

type Grant = BenefitPermission | [BenefitPermission, 'self'];

const OWN: Grant[] = [
  ['benefits.self.manage', 'self'],
  ['benefits.document.read', 'self'],
];

const ADMINISTRATOR: Grant[] = [
  'benefits.self.manage',
  'benefits.policy.read',
  'benefits.enrolment.read',
  'benefits.enrolment.manage',
  'benefits.claim.read',
  'benefits.claim.manage',
  'benefits.insurer.export',
  'benefits.document.read',
];

export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: Object.keys(benefitPermissions) as BenefitPermission[],
  hr_admin: [...ADMINISTRATOR, 'benefits.policy.manage'],
  hr_executive: ADMINISTRATOR,
  payroll: OWN,
  director: OWN,
  hiring_manager: OWN,
  interviewer: OWN,
  employee: OWN,
  it_support: OWN,
  office_admin: OWN,
};
