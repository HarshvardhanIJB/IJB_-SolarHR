import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the petty-cash module (WP-43). Approving is not a permission: the
 * approval engine resolves approvers from each workflow (data) and never lets a custodian approve
 * for their own float. "Accounts" is the `payroll` role (finance, as expenses uses it); a
 * custodian is any employee named on a float, limited to their own (`self`).
 */
export const pettyCashPermissions = definePermissions({
  'pettycash.float.read': 'See petty cash floats, their cash book, vouchers and day closes',
  'pettycash.voucher.record':
    'As the custodian of a float: record vouchers, close days, receive cash and sign a handover',
  'pettycash.float.manage': 'Propose a float, its limit, a top-up or a handover',
  'pettycash.register.export': 'Download the voucher register and cash book as Excel',
  'pettycash.settings.read': 'See the petty cash limits',
  'pettycash.settings.manage': 'Propose a change to the petty cash limits',
});
export type PettyCashPermission = keyof typeof pettyCashPermissions;

/** Permission keys granted to each starter role ([key, scopeLimit] caps the scope). */
export const ROLE_GRANTS: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['pettycash.*'],
  payroll: [
    'pettycash.float.read',
    'pettycash.float.manage',
    'pettycash.register.export',
    'pettycash.settings.read',
    'pettycash.settings.manage',
  ],
  // The director approves floats and limits, so reads what is approved.
  director: ['pettycash.float.read', 'pettycash.settings.read'],
  employee: [
    ['pettycash.float.read', 'self'],
    ['pettycash.voucher.record', 'self'],
    ['pettycash.register.export', 'self'],
    'pettycash.settings.read',
  ],
};
