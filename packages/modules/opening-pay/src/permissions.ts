import { definePermissions } from '@solarhr/core';

/**
 * Opening pay and tax figures decide the tax of every first pay run, so they are payroll's alone,
 * each right at the holder's scope, and the database checks them again (migration guards). The
 * administrator is not given them.
 */
export const openingPayPermissions = definePermissions({
  'opening_pay.figures.read': 'Read the pay and tax brought in for earlier months',
  'opening_pay.figures.prepare':
    'Bring in pay and tax of earlier months (approved by another user)',
  'opening_pay.figures.approve': 'Approve pay and tax brought in by someone else',
});
export type OpeningPayPermission = keyof typeof openingPayPermissions;

export const ROLE_GRANTS: Record<string, OpeningPayPermission[]> = {
  payroll: [
    'opening_pay.figures.read',
    'opening_pay.figures.prepare',
    'opening_pay.figures.approve',
  ],
};
