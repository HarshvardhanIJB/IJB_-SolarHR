import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of loans and salary advances (WP-38). Seeded onto the starter roles by
 * `seed.ts`. Approving is not a permission: the approval engine resolves the approvers from the
 * workflow (data), and the person who asked for a loan or approved it cannot pay it out.
 */
export const loanPermissions = definePermissions({
  'loans.loan.request': 'Ask for a loan or salary advance for yourself and withdraw your request',
  'loans.loan.raise': 'Raise a loan or advance on behalf of someone in scope',
  'loans.loan.read': 'See loans, their schedule and recoveries (own, team or wider)',
  'loans.loan.disburse': 'Record that an approved loan was paid out',
  'loans.change.request': 'Ask to pause, close early or write off a loan',
  'loans.balance.read': 'Read what a person still owes on loans (for a final settlement)',
});
export type LoanPermission = keyof typeof loanPermissions;

type Grant = LoanPermission | [LoanPermission, 'team' | 'self'];

export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: Object.keys(loanPermissions) as LoanPermission[],
  hr_admin: [
    'loans.loan.request',
    'loans.loan.raise',
    'loans.loan.read',
    'loans.change.request',
    'loans.balance.read',
  ],
  hr_executive: ['loans.loan.request', 'loans.loan.raise', 'loans.loan.read'],
  payroll: ['loans.loan.request', 'loans.loan.read', 'loans.loan.disburse', 'loans.balance.read'],
  director: ['loans.loan.request', ['loans.loan.read', 'self']],
  hiring_manager: ['loans.loan.request', ['loans.loan.read', 'self']],
  interviewer: ['loans.loan.request', ['loans.loan.read', 'self']],
  employee: ['loans.loan.request', ['loans.loan.read', 'self']],
};
