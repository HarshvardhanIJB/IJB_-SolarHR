import { pettyCashChanges, pettyCashFloats } from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { AUDIT } from './constants';
import { pettyCashPermissions as p } from './permissions';

/*
 * A float is scoped by its legal entity and by its custodian (self). Everything hanging off a float
 * (drafts, vouchers, day closes, replenishments) is read through it: whoever may read the float
 * reads its whole book, and nobody else does.
 */
export const floatsResource = defineResource({
  type: AUDIT.float,
  table: pettyCashFloats,
  permissions: {
    read: p['pettycash.float.read'],
    create: p['pettycash.float.manage'],
    update: p['pettycash.float.manage'],
    delete: p['pettycash.float.manage'],
  },
  scope: { entity: pettyCashFloats.legalEntityId, subject: pettyCashFloats.custodianPersonId },
});

export const changesResource = defineResource({
  type: AUDIT.change,
  table: pettyCashChanges,
  permissions: {
    read: p['pettycash.float.read'],
    create: p['pettycash.float.manage'],
    update: p['pettycash.float.manage'],
    delete: p['pettycash.float.manage'],
  },
  scope: { entity: pettyCashChanges.legalEntityId, subject: pettyCashChanges.custodianPersonId },
});
