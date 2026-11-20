import { definePermissions } from '@solarhr/core';

/** Permission catalogue of the rules studio (WP-06). Rule packs are organisation-wide. */
export const rulesPermissions = definePermissions({
  'rules.pack.read': 'View rule packs, their versions, sources and sign-off state',
  'rules.version.manage':
    'Draft, edit, upload and submit changes to rule values (an approval decides)',
  'rules.value.verify': 'Mark rule values as verified (not values you entered yourself)',
});
export type RulesPermission = keyof typeof rulesPermissions;
