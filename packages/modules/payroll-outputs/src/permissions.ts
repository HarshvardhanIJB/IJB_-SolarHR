import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the payroll outputs (WP-34). Every file here holds salary data and the bank
 * file holds account numbers, so each kind of output has its own right and the bank file's makers,
 * releasers and downloaders are separate rights.
 */
export const payrollOutputsPermissions = definePermissions({
  'payroll.payslip.own': 'See and download your own payslips',
  'payroll.payslip.read': 'See the payslips of a run and open any of them',
  'payroll.payslip.regenerate':
    'Make a payslip again when its layout has changed (never its figures)',
  'payroll.register.read': 'See and download the salary register of a locked run',
  'payroll.bankfile.read': 'See the bank files of a run and the payment status of each person',
  'payroll.bankfile.generate': 'Make a bank payout file (it holds full account numbers)',
  'payroll.bankfile.release': 'Release a bank file made by someone else',
  'payroll.bankfile.download': 'Download a released bank file',
  'payroll.payment.record':
    'Record paid, failed or returned for payments, by hand or from the bank’s file',
  'payroll.layout.manage': 'Add and change bank file layouts',
  'payroll.journal.read': 'See the accounting journal of a locked run and download it',
  'payroll.mapping.manage': 'Change which ledger each pay line posts to',
  'payroll.cost.read': 'See cost reports by department, grade, entity and location',
  'payroll.doclayout.read': 'See the layouts of the payslip, register and settlement statement',
  'payroll.doclayout.manage':
    'Propose a change to those layouts (someone else approves it before it applies)',
});
export type PayrollOutputsPermission = keyof typeof payrollOutputsPermissions;
const p = payrollOutputsPermissions;

/** Permission keys the seed grants to each starter role. */
export const ROLE_GRANTS: Record<string, string[]> = {
  admin: ['payroll.*'],
  employee: ['payroll.payslip.own'],
  payroll: [
    'payroll.payslip.read',
    'payroll.payslip.regenerate',
    'payroll.register.read',
    'payroll.bankfile.read',
    'payroll.bankfile.generate',
    'payroll.bankfile.release',
    'payroll.bankfile.download',
    'payroll.payment.record',
    'payroll.layout.manage',
    'payroll.journal.read',
    'payroll.mapping.manage',
    'payroll.doclayout.read',
    'payroll.doclayout.manage',
    'people.bank.payout.read',
  ],
  hr_admin: [
    'payroll.payslip.read',
    'payroll.register.read',
    'payroll.bankfile.read',
    'payroll.bankfile.release',
    'payroll.journal.read',
    'payroll.cost.read',
    'payroll.doclayout.read',
    'payroll.doclayout.manage',
  ],
  // HR executives see which slips exist, never a figure (that needs the run's result right too).
  hr_executive: ['payroll.payslip.read'],
  director: ['payroll.register.read', 'payroll.cost.read'],
};
void p;
