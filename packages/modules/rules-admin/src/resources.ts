import { defineResource } from '@solarhr/core';
import { rulePacks, ruleVersions, ruleFieldProvenance, rulePins } from '@solarhr/db';
import { rulesPermissions as p } from './permissions';

const manage = (read: string, write: string) => ({
  read,
  create: write,
  update: write,
  delete: write,
});

/** Packs, versions, provenance and pins are organisation-wide: holding the permission is enough. */
export const rulePacksResource = defineResource({
  type: 'rules.pack',
  table: rulePacks,
  permissions: manage(p['rules.pack.read'], p['rules.version.manage']),
  scope: {},
  orgWideRead: true,
});

export const ruleVersionsResource = defineResource({
  type: 'rules.version',
  table: ruleVersions,
  permissions: manage(p['rules.pack.read'], p['rules.version.manage']),
  scope: {},
  orgWideRead: true,
});

export const ruleProvenanceResource = defineResource({
  type: 'rules.field',
  table: ruleFieldProvenance,
  permissions: manage(p['rules.pack.read'], p['rules.value.verify']),
  scope: {},
  orgWideRead: true,
});

export const rulePinsResource = defineResource({
  type: 'rules.pin',
  table: rulePins,
  permissions: manage(p['rules.pack.read'], p['rules.version.manage']),
  scope: {},
  orgWideRead: true,
});
