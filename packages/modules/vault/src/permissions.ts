import { definePermissions } from '@solarhr/core';

export const vaultPermissions = definePermissions({
  'vault.file.read': 'See a person’s file, what is missing from it, and the vault overview',
  'vault.checklist.manage': 'Define what a person’s file should contain',
  'vault.hold.place': 'Place legal holds, see them and ask for one to be released',
  'vault.hold.release': 'See legal holds and approve a release',
  'vault.export.request': 'Ask for a person’s file or a period’s statutory records as a bundle',
  'vault.export.approve': 'Approve a bundle asked for by someone else',
  'vault.policy.manage': 'Propose which signature methods the company accepts',
});

const p = vaultPermissions;

export const ROLE_GRANTS: Record<string, string[]> = {
  // The administrator role holds every permission of the product.
  admin: Object.values(p),
  hr_admin: Object.values(p),
  director: [p['vault.file.read'], p['vault.hold.release'], p['vault.export.approve']],
  hr_executive: [p['vault.file.read']],
};
