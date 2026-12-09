import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the assets module (WP-55). The holder of a thing needs no permission to
 * see it, acknowledge it or report it lost: ownership of the person record is the right.
 */
export const assetsPermissions = definePermissions({
  'assets.register.read': 'View the asset register, handovers and reports in scope',
  'assets.register.manage': 'Add equipment, issue and take back items, and handle loss reports',
  'assets.catalog.manage': 'Manage asset types and standard kits',
  'assets.write_off.approve': 'Approve retiring or writing off equipment',
  'assets.recovery.prepare': 'Prepare the asset clearance and recovery of a person who is leaving',
  'assets.recovery.approve': 'Approve asset recoveries',
  'assets.recovery.read': 'Read approved asset recoveries (for the final settlement)',
});
export type AssetsPermission = keyof typeof assetsPermissions;

type Grant = AssetsPermission | [AssetsPermission, 'team' | 'self'];

const staff: Grant[] = ['assets.register.read', 'assets.register.manage'];

export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: Object.keys(assetsPermissions) as AssetsPermission[],
  hr_admin: Object.keys(assetsPermissions) as AssetsPermission[],
  hr_executive: [
    ...staff,
    'assets.catalog.manage',
    'assets.recovery.prepare',
    'assets.recovery.read',
  ],
  it_support: [...staff],
  office_admin: [...staff],
  payroll: ['assets.register.read', 'assets.recovery.read'],
  director: ['assets.register.read'],
  hiring_manager: [['assets.register.read', 'team']],
};
