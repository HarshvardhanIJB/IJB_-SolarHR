import {
  periodCloseAdjustments,
  periodCloseOvertime,
  periodClosePeriods,
  periodCloseRequests,
  periodCloseSettings,
} from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { AUDIT } from './constants';
import { periodClosePermissions as p } from './permissions';

/*
 * Scoped resources. Periods and settings are organisation data (read by anyone who holds the
 * permission); overtime and adjustments belong to a person, so they are scoped by person, entity
 * and department like attendance records.
 */

export const settingsResource = defineResource({
  type: AUDIT.settings,
  table: periodCloseSettings,
  permissions: {
    read: p['period.cycle.read'],
    create: p['period.cycle.manage'],
    update: p['period.cycle.manage'],
    delete: p['period.cycle.manage'],
  },
  scope: {},
  orgWideRead: true,
});

export const periodsResource = defineResource({
  type: AUDIT.period,
  table: periodClosePeriods,
  permissions: {
    read: p['period.period.read'],
    create: p['period.close.prepare'],
    update: p['period.close.prepare'],
    delete: p['period.close.prepare'],
  },
  scope: { entity: periodClosePeriods.legalEntityId },
  orgWideRead: true,
});

export const requestsResource = defineResource({
  type: AUDIT.request,
  table: periodCloseRequests,
  permissions: {
    read: p['period.period.read'],
    create: p['period.close.prepare'],
    update: p['period.close.prepare'],
    delete: p['period.close.prepare'],
  },
  scope: { entity: periodCloseRequests.legalEntityId },
  orgWideRead: true,
});

export const overtimeResource = defineResource({
  type: AUDIT.overtime,
  table: periodCloseOvertime,
  permissions: {
    read: p['period.overtime.read'],
    create: p['period.overtime.compute'],
    update: p['period.overtime.compute'],
    delete: p['period.overtime.compute'],
  },
  scope: {
    entity: periodCloseOvertime.legalEntityId,
    department: periodCloseOvertime.departmentId,
    subject: periodCloseOvertime.personId,
  },
});

export const adjustmentsResource = defineResource({
  type: AUDIT.adjustment,
  table: periodCloseAdjustments,
  permissions: {
    read: p['period.adjustment.read'],
    create: p['period.adjustment.request'],
    update: p['period.adjustment.request'],
    delete: p['period.adjustment.request'],
  },
  scope: {
    entity: periodCloseAdjustments.legalEntityId,
    department: periodCloseAdjustments.departmentId,
    subject: periodCloseAdjustments.personId,
  },
});
