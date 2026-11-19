import {
  departments,
  legalEntities,
  legalEntityBankAccounts,
  legalEntityRegistrations,
  locations,
  roleAssignments,
  rolePermissions,
  roles,
  sequenceFormats,
  users,
} from '@solarhr/db';
import { defineResource } from './access/scope';
import { corePermissions as p } from './access/permissions';

/*
 * Resource definitions for the core tables. Pass them to the ScopedSession helpers
 * (`s.list(departmentsResource)`). Modules define their own the same way.
 */

const manage = (read: string, write: string) => ({
  read,
  create: write,
  update: write,
  delete: write,
});

export const legalEntitiesResource = defineResource({
  type: 'core.legal_entity',
  table: legalEntities,
  permissions: manage(p['core.entity.read'], p['core.entity.manage']),
  scope: { entity: legalEntities.id },
  orgWideRead: true,
  sensitive: { panEnc: { kind: 'pan', purpose: 'legal_entities.pan' } },
});

export const registrationsResource = defineResource({
  type: 'core.legal_entity_registration',
  table: legalEntityRegistrations,
  permissions: manage(p['core.entity.read'], p['core.entity.manage']),
  scope: { entity: legalEntityRegistrations.legalEntityId },
});

export const bankAccountsResource = defineResource({
  type: 'core.legal_entity_bank_account',
  table: legalEntityBankAccounts,
  permissions: manage(p['core.bank_account.read'], p['core.bank_account.manage']),
  scope: { entity: legalEntityBankAccounts.legalEntityId },
  sensitive: {
    accountNumberEnc: {
      kind: 'bank_account',
      purpose: 'legal_entity_bank_accounts.account_number',
    },
  },
});

export const locationsResource = defineResource({
  type: 'core.location',
  table: locations,
  permissions: manage(p['core.location.read'], p['core.location.manage']),
  scope: { entity: locations.legalEntityId },
  orgWideRead: true,
});

/** Department scope covers a department and its children; reads are scoped too. */
export const departmentsResource = defineResource({
  type: 'core.department',
  table: departments,
  permissions: manage(p['core.department.read'], p['core.department.manage']),
  scope: { department: departments.id },
});

export const usersResource = defineResource({
  type: 'core.user',
  table: users,
  permissions: manage(p['core.user.read'], p['core.user.manage']),
  scope: { subject: users.id },
});

export const rolesResource = defineResource({
  type: 'core.role',
  table: roles,
  permissions: manage(p['core.role.read'], p['core.role.manage']),
  scope: {},
  orgWideRead: true,
});

export const rolePermissionsResource = defineResource({
  type: 'core.role_permission',
  table: rolePermissions,
  permissions: manage(p['core.role.read'], p['core.role.manage']),
  scope: {},
  orgWideRead: true,
});

export const roleAssignmentsResource = defineResource({
  type: 'core.role_assignment',
  table: roleAssignments,
  permissions: manage(p['core.role.read'], p['core.role.manage']),
  scope: { subject: roleAssignments.userId },
});

export const sequenceFormatsResource = defineResource({
  type: 'core.sequence_format',
  table: sequenceFormats,
  permissions: manage(p['core.sequence.manage'], p['core.sequence.manage']),
  scope: { entity: sequenceFormats.legalEntityId },
});
