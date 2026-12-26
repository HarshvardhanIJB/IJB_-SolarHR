import { definePermissions, type RoleSpec } from '@solarhr/core';

/**
 * Permission catalogue of offboarding (WP-54). The person leaving needs only `offboarding.exit.own`
 * for their own exit: resign, see where it stands, withdraw, answer the exit interview and download
 * their letters. Every other right is about other people's exits, within the holder's scope.
 */
export const offboardingPermissions = definePermissions({
  'offboarding.exit.own':
    'Resign, follow your own exit, answer the exit interview, get your letters',
  'offboarding.case.read': 'See exit cases in scope, with the kind of exit and its grounds',
  'offboarding.case.raise':
    'Raise a termination, retrenchment, dismissal, contract end, retirement, death or disablement',
  'offboarding.case.approve': 'Approve an exit (never one you raised or your own)',
  'offboarding.resignation.review':
    'See the resignations of the people who report to you (no other kind of exit)',
  'offboarding.clearance.it': 'Clear the IT items of a person who is leaving',
  'offboarding.clearance.admin': 'Clear the administration and facilities items of a leaver',
  'offboarding.clearance.finance': 'Clear the finance items (advances, loans, claims) of a leaver',
  'offboarding.clearance.hr': 'Clear the HR items (handover, records) of a leaver',
  'offboarding.clearance.override':
    'Let the final settlement go ahead before every clearance item is cleared, with a reason',
  'offboarding.interview.read': 'Read exit interview answers (confidential)',
  'offboarding.interview.record': 'Record exit interview answers for a person who is leaving',
  'offboarding.rehire.read': 'See whether a former employee may be hired again',
  'offboarding.rehire.manage': 'Decide whether a former employee may be hired again',
  'offboarding.letter.issue': 'Prepare the relieving and experience letters of a leaver',
  'offboarding.letter.sign': 'Sign relieving and experience letters as an authorised signatory',
  'offboarding.absence.read':
    'See cases of people absent without notice: notices, replies and decisions',
  'offboarding.absence.open': 'Open a case for a person who has stopped coming without notice',
  'offboarding.absence.notice': 'Prepare and send absence notices and record replies received',
  'offboarding.absence.decide':
    'Propose how an absence case ends and choose how the person is paid meanwhile',
  'offboarding.absence.approve': 'Approve a return from absence (never one you proposed)',
});
export type OffboardingPermission = keyof typeof offboardingPermissions;

type Grant = OffboardingPermission | [OffboardingPermission, 'team' | 'self'];

const ALL = Object.keys(offboardingPermissions) as OffboardingPermission[];

/** Starter roles. The checklist names which clearance permission signs each item (the pack). */
export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: ALL,
  hr_admin: ALL,
  hr_executive: [
    'offboarding.exit.own',
    'offboarding.case.read',
    'offboarding.case.raise',
    'offboarding.clearance.hr',
    'offboarding.interview.record',
    'offboarding.letter.issue',
    'offboarding.absence.read',
    'offboarding.absence.open',
    'offboarding.absence.notice',
    'offboarding.absence.decide',
  ],
  director: [
    'offboarding.exit.own',
    'offboarding.case.read',
    'offboarding.case.approve',
    'offboarding.letter.sign',
    'offboarding.absence.read',
    'offboarding.absence.approve',
  ],
  payroll: ['offboarding.exit.own', 'offboarding.clearance.finance'],
  it_support: ['offboarding.exit.own', 'offboarding.clearance.it'],
  office_admin: ['offboarding.exit.own', 'offboarding.clearance.admin'],
  hiring_manager: ['offboarding.exit.own', ['offboarding.resignation.review', 'team']],
  employee: ['offboarding.exit.own'],
};

/**
 * The role a person holds once they have left (`former_employee`): their own documents only. Its
 * permissions are owned by the modules that serve those documents.
 */
export const FORMER_ROLE = 'former_employee';
export const FORMER_ROLE_GRANTS: string[] = [
  'offboarding.exit.own',
  'payroll.payslip.own',
  'settlements.statement.own',
];

/** The former-employee role as data: the seed creates it, and the access job does if it is gone. */
export const FORMER_ROLE_SPEC: RoleSpec = {
  key: FORMER_ROLE,
  name: 'Former employee',
  description: 'Someone who has left: reads their own payslips, settlement statement and letters.',
  permissions: FORMER_ROLE_GRANTS.map((permission) => [permission, null] as const),
};

/** The clearance permissions a checklist item may name (anything else in the pack is refused). */
export const CLEARANCE_PERMISSIONS = [
  'offboarding.clearance.it',
  'offboarding.clearance.admin',
  'offboarding.clearance.finance',
  'offboarding.clearance.hr',
] as const;
