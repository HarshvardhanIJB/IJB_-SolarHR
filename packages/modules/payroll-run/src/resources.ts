import {
  payrollAdjustmentTypes,
  payrollAdjustments,
  payrollHolds,
  payrollPayGroups,
  payrollPayGroupVersions,
  payrollRunPeople,
  payrollRuns,
} from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { AUDIT } from './constants';
import { payrollRunPermissions as p } from './permissions';

/*
 * Scoped resources. Pay groups, runs and their people belong to a legal entity, so a payroll officer
 * scoped to one entity sees that entity's payroll only. Reading a run is `payroll.run.read`; the
 * figures inside are sealed and opened only by services that also check `payroll.result.read`.
 */

export const payGroupsResource = defineResource({
  type: AUDIT.group,
  table: payrollPayGroups,
  permissions: {
    read: p['payroll.group.read'],
    create: p['payroll.group.manage'],
    update: p['payroll.group.manage'],
    delete: p['payroll.group.manage'],
  },
  scope: { entity: payrollPayGroups.legalEntityId },
});

export const payGroupVersionsResource = defineResource({
  type: AUDIT.groupVersion,
  table: payrollPayGroupVersions,
  permissions: {
    read: p['payroll.group.read'],
    create: p['payroll.group.manage'],
    update: p['payroll.group.manage'],
    delete: p['payroll.group.manage'],
  },
  scope: {},
  orgWideRead: true,
});

export const runsResource = defineResource({
  type: AUDIT.run,
  table: payrollRuns,
  permissions: {
    read: p['payroll.run.read'],
    create: p['payroll.run.prepare'],
    update: p['payroll.run.prepare'],
    delete: p['payroll.run.prepare'],
  },
  scope: { entity: payrollRuns.legalEntityId },
});

export const runPeopleResource = defineResource({
  type: AUDIT.person,
  table: payrollRunPeople,
  permissions: {
    read: p['payroll.run.read'],
    create: p['payroll.run.prepare'],
    update: p['payroll.run.prepare'],
    delete: p['payroll.run.prepare'],
  },
  scope: { entity: payrollRunPeople.legalEntityId, subject: payrollRunPeople.personId },
});

export const adjustmentTypesResource = defineResource({
  type: AUDIT.adjustmentType,
  table: payrollAdjustmentTypes,
  permissions: {
    read: p['payroll.adjustment.read'],
    create: p['payroll.catalogue.manage'],
    update: p['payroll.catalogue.manage'],
    delete: p['payroll.catalogue.manage'],
  },
  scope: {},
  orgWideRead: true,
});

export const adjustmentsResource = defineResource({
  type: AUDIT.adjustment,
  table: payrollAdjustments,
  permissions: {
    read: p['payroll.adjustment.read'],
    create: p['payroll.adjustment.request'],
    update: p['payroll.adjustment.request'],
    delete: p['payroll.adjustment.request'],
  },
  scope: { subject: payrollAdjustments.personId },
});

export const holdsResource = defineResource({
  type: AUDIT.hold,
  table: payrollHolds,
  permissions: {
    read: p['payroll.hold.read'],
    create: p['payroll.hold.request'],
    update: p['payroll.hold.request'],
    delete: p['payroll.hold.request'],
  },
  scope: { subject: payrollHolds.personId },
});
