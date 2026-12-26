import {
  attendanceDailyRecords,
  attendanceHolidayClaims,
  attendanceLocationSettings,
  attendanceLocations,
  attendanceRegularisations,
  attendanceRosterAssignments,
  attendanceShifts,
  attendanceWeekPatterns,
} from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { attendancePermissions as p } from './permissions';
import { AUDIT } from './constants';

/*
 * Scoped resources. Person-keyed rows are scoped by their `person_id` (the subject resolver
 * returns person ids for self and team) and, where the row carries them, by the seat's legal
 * entity and department.
 */

export const recordsResource = defineResource({
  type: AUDIT.record,
  table: attendanceDailyRecords,
  permissions: {
    read: p['attendance.record.read'],
    create: p['attendance.record.recompute'],
    update: p['attendance.record.recompute'],
    delete: p['attendance.record.recompute'],
  },
  scope: {
    entity: attendanceDailyRecords.legalEntityId,
    department: attendanceDailyRecords.departmentId,
    subject: attendanceDailyRecords.personId,
  },
});

export const regularisationsResource = defineResource({
  type: AUDIT.regularisation,
  table: attendanceRegularisations,
  permissions: {
    read: p['attendance.regularisation.read'],
    create: p['attendance.regularisation.request'],
    update: p['attendance.regularisation.request'],
    delete: p['attendance.regularisation.request'],
  },
  scope: {
    entity: attendanceRegularisations.legalEntityId,
    department: attendanceRegularisations.departmentId,
    subject: attendanceRegularisations.personId,
  },
});

export const claimsResource = defineResource({
  type: AUDIT.claim,
  table: attendanceHolidayClaims,
  permissions: {
    read: p['attendance.holiday_work.read'],
    create: p['attendance.record.recompute'],
    update: p['attendance.record.recompute'],
    delete: p['attendance.record.recompute'],
  },
  scope: {
    entity: attendanceHolidayClaims.legalEntityId,
    department: attendanceHolidayClaims.departmentId,
    subject: attendanceHolidayClaims.personId,
  },
});

const rosterRead = p['attendance.roster.read'];
const rosterWrite = p['attendance.roster.manage'];

export const shiftsResource = defineResource({
  type: AUDIT.shift,
  table: attendanceShifts,
  permissions: { read: rosterRead, create: rosterWrite, update: rosterWrite, delete: rosterWrite },
  scope: {},
  orgWideRead: true,
});

export const weekPatternsResource = defineResource({
  type: AUDIT.pattern,
  table: attendanceWeekPatterns,
  permissions: { read: rosterRead, create: rosterWrite, update: rosterWrite, delete: rosterWrite },
  scope: {},
  orgWideRead: true,
});

export const rosterResource = defineResource({
  type: AUDIT.roster,
  table: attendanceRosterAssignments,
  permissions: { read: rosterRead, create: rosterWrite, update: rosterWrite, delete: rosterWrite },
  scope: {},
  orgWideRead: true,
});

export const locationsBoundaryResource = defineResource({
  type: AUDIT.location,
  table: attendanceLocations,
  permissions: {
    read: rosterRead,
    create: p['attendance.location.manage'],
    update: p['attendance.location.manage'],
    delete: p['attendance.location.manage'],
  },
  scope: {},
  orgWideRead: true,
});

export const locationSettingsResource = defineResource({
  type: AUDIT.locationSettings,
  table: attendanceLocationSettings,
  permissions: {
    read: p['attendance.location.view'],
    create: p['attendance.location.manage'],
    update: p['attendance.location.manage'],
    delete: p['attendance.location.manage'],
  },
  scope: {},
  orgWideRead: true,
});
