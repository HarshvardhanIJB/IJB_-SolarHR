import { definePermissions } from '@solarhr/core';

/**
 * A declaration shows rent, loans, insurance, medical spending and donations: the employee reads
 * their own, payroll reads what it verifies, nobody else (the database checks the same). Changing
 * the dates and reopening a locked regime are approved by another user through the approval engine.
 */
export const taxPermissions = definePermissions({
  'tax.declaration.own': 'Declare your own tax and see what it does to your pay',
  'tax.declaration.verify': 'Read employees’ tax declarations and verify their proofs',
  'tax.regime.reopen': 'Ask to reopen an employee’s locked tax regime',
  'tax.window.read': 'See the tax declaration dates',
  'tax.window.manage': 'Change the tax declaration dates (approved by another user)',
});
export type TaxPermission = keyof typeof taxPermissions;

type Grant = TaxPermission | [TaxPermission, 'team' | 'self'];

export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: Object.keys(taxPermissions) as TaxPermission[],
  payroll: [
    'tax.declaration.own',
    'tax.declaration.verify',
    'tax.regime.reopen',
    'tax.window.read',
    'tax.window.manage',
  ],
  hr_admin: ['tax.declaration.own', 'tax.window.read'],
  hr_executive: ['tax.declaration.own'],
  director: ['tax.declaration.own'],
  hiring_manager: ['tax.declaration.own'],
  interviewer: ['tax.declaration.own'],
  employee: ['tax.declaration.own'],
};
