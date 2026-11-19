import { defineResource, departmentsResource } from '@solarhr/core';
import {
  costCentres,
  designations,
  grades,
  orgImportBatches,
  people,
  positionChangeRequests,
  positionVersions,
} from '@solarhr/db';
import { orgPermissions as p } from './permissions';

const manage = (read: string, write: string) => ({
  read,
  create: write,
  update: write,
  delete: write,
});

export { departmentsResource };

export const gradesResource = defineResource({
  type: 'org.grade',
  table: grades,
  permissions: manage(p['org.grade.read'], p['org.grade.manage']),
  scope: {},
  orgWideRead: true,
});

export const designationsResource = defineResource({
  type: 'org.designation',
  table: designations,
  permissions: manage(p['org.designation.read'], p['org.designation.manage']),
  scope: {},
  orgWideRead: true,
});

export const costCentresResource = defineResource({
  type: 'org.cost_centre',
  table: costCentres,
  permissions: manage(p['org.cost_centre.read'], p['org.cost_centre.manage']),
  scope: {},
  orgWideRead: true,
});

/**
 * Position versions are the scoped record: entity and department scope apply to the version in
 * force. Writes never go through the generic helpers: structure changes are applied by an
 * approved change request.
 */
export const positionsResource = defineResource({
  type: 'org.position',
  table: positionVersions,
  permissions: manage(p['org.position.read'], p['org.position.manage']),
  scope: { entity: positionVersions.legalEntityId, department: positionVersions.departmentId },
});

export const changeRequestsResource = defineResource({
  type: 'org.position_change',
  table: positionChangeRequests,
  permissions: manage(p['org.position.read'], p['org.position.manage']),
  scope: {
    entity: positionChangeRequests.legalEntityId,
    department: positionChangeRequests.departmentId,
  },
});

/** Imports are organisation-wide work: only holders at "all" scope see or change them. */
export const importBatchesResource = defineResource({
  type: 'org.import_batch',
  table: orgImportBatches,
  permissions: manage(p['org.import.read'], p['org.import.manage']),
  scope: {},
});

/** People are read through the positions their employment places them in (see `people.ts`). */
export const peopleResource = defineResource({
  type: 'org.person',
  table: people,
  permissions: manage(p['org.person.read'], p['org.position.manage']),
  scope: {},
});
