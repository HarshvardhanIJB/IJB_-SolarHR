import {
  legalEntities,
  statutoryChallans,
  statutoryFilings,
  statutoryObligations,
  statutoryRegisterFiles,
} from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { AUDIT } from './constants';

/*
 * Scoped resources. Everything here belongs to a legal entity, so a person scoped to one entity sees
 * that entity's calendar and filings only.
 */

/** The legal entities the caller may see the calendar of (their scope, not the whole organisation). */
export const calendarEntitiesResource = defineResource({
  type: 'core.legal_entity',
  table: legalEntities,
  permissions: {
    read: 'statutory.calendar.read',
    create: 'statutory.settings.manage',
    update: 'statutory.settings.manage',
    delete: 'statutory.settings.manage',
  },
  scope: { entity: legalEntities.id },
});

export const obligationsResource = defineResource({
  type: AUDIT.obligation,
  table: statutoryObligations,
  permissions: {
    read: 'statutory.calendar.read',
    create: 'statutory.filing.read',
    update: 'statutory.settings.manage',
    delete: 'statutory.settings.manage',
  },
  scope: { entity: statutoryObligations.legalEntityId },
});

export const filingsResource = defineResource({
  type: AUDIT.filing,
  table: statutoryFilings,
  permissions: {
    read: 'statutory.filing.read',
    create: 'statutory.filing.prepare',
    update: 'statutory.filing.prepare',
    delete: 'statutory.filing.prepare',
  },
  scope: { entity: statutoryFilings.legalEntityId },
});

export const challansResource = defineResource({
  type: AUDIT.challan,
  table: statutoryChallans,
  permissions: {
    read: 'statutory.filing.read',
    create: 'statutory.challan.record',
    update: 'statutory.challan.confirm',
    delete: 'statutory.challan.confirm',
  },
  scope: { entity: statutoryChallans.legalEntityId },
});

export const registerFilesResource = defineResource({
  type: AUDIT.register,
  table: statutoryRegisterFiles,
  permissions: {
    read: 'statutory.register.read',
    create: 'statutory.register.read',
    update: 'statutory.register.read',
    delete: 'statutory.register.read',
  },
  scope: { entity: statutoryRegisterFiles.legalEntityId },
});

/** The legal entities the caller may make a muster for (their scope). */
export const musterEntitiesResource = defineResource({
  type: 'core.legal_entity',
  table: legalEntities,
  permissions: {
    read: 'statutory.muster.read',
    create: 'statutory.muster_layout.manage',
    update: 'statutory.muster_layout.manage',
    delete: 'statutory.muster_layout.manage',
  },
  scope: { entity: legalEntities.id },
});
