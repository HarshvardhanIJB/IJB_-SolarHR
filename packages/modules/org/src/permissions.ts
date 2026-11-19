import { definePermissions } from '@solarhr/core';

/** Permission catalogue of the organisation module (WP-10). Seeded onto the starter roles. */
export const orgPermissions = definePermissions({
  'org.position.read': 'View positions, their holders and reporting lines in scope',
  'org.position.manage':
    'Propose structure changes (create, change, freeze, close, move a position) and edit job descriptions in scope',
  'org.person.read': 'View the people who hold positions (name and work email) in scope',
  'org.person.contact.read': 'See phone numbers without masking',
  'org.grade.read': 'View grades',
  'org.grade.manage': 'Create and change grades',
  'org.designation.read': 'View designations',
  'org.designation.manage': 'Create and change designations',
  'org.cost_centre.read': 'View cost centres',
  'org.cost_centre.manage': 'Create and change cost centres',
  'org.import.read': 'View organisation imports',
  'org.import.manage': 'Upload, review and submit organisation imports',
});
export type OrgPermission = keyof typeof orgPermissions;
