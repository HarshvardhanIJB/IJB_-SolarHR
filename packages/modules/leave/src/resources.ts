import {
  leaveAdjustments,
  leaveCancellations,
  leaveHolidayCalendarVersions,
  leaveHolidayCalendars,
  leaveHolidays,
  leaveLedgerEntries,
  leaveLossOfPay,
  leaveRequests,
  leaveTypeVersions,
  leaveTypes,
} from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { leavePermissions as p } from './permissions';
import { AUDIT } from './constants';

/*
 * Scoped resources. Person-keyed rows are scoped by `person_id` (the subject resolver returns person
 * ids for self and team) and by the seat's legal entity and department copied onto the row. Reference
 * data (types, calendars) is readable organisation-wide with its read permission.
 */

export const typesResource = defineResource({
  type: AUDIT.type,
  table: leaveTypes,
  permissions: {
    read: p['leave.type.read'],
    create: p['leave.type.manage'],
    update: p['leave.type.manage'],
    delete: p['leave.type.manage'],
  },
  scope: {},
  orgWideRead: true,
});

export const typeVersionsResource = defineResource({
  type: AUDIT.type,
  table: leaveTypeVersions,
  permissions: {
    read: p['leave.type.read'],
    create: p['leave.type.manage'],
    update: p['leave.type.manage'],
    delete: p['leave.type.manage'],
  },
  scope: {},
  orgWideRead: true,
});

const holidayRead = p['leave.holiday.read'];
const holidayWrite = p['leave.holiday.manage'];

export const calendarsResource = defineResource({
  type: AUDIT.calendar,
  table: leaveHolidayCalendars,
  permissions: {
    read: holidayRead,
    create: holidayWrite,
    update: holidayWrite,
    delete: holidayWrite,
  },
  scope: {},
  orgWideRead: true,
});

export const calendarVersionsResource = defineResource({
  type: AUDIT.calendar,
  table: leaveHolidayCalendarVersions,
  permissions: {
    read: holidayRead,
    create: holidayWrite,
    update: holidayWrite,
    delete: holidayWrite,
  },
  scope: {},
  orgWideRead: true,
});

export const holidaysResource = defineResource({
  type: AUDIT.holiday,
  table: leaveHolidays,
  permissions: {
    read: holidayRead,
    create: holidayWrite,
    update: holidayWrite,
    delete: holidayWrite,
  },
  scope: {},
  orgWideRead: true,
});

export const ledgerResource = defineResource({
  type: AUDIT.ledger,
  table: leaveLedgerEntries,
  permissions: {
    read: p['leave.balance.read'],
    create: p['leave.accrual.run'],
    update: p['leave.accrual.run'],
    delete: p['leave.accrual.run'],
  },
  scope: {
    entity: leaveLedgerEntries.legalEntityId,
    department: leaveLedgerEntries.departmentId,
    subject: leaveLedgerEntries.personId,
  },
});

export const requestsResource = defineResource({
  type: AUDIT.request,
  table: leaveRequests,
  permissions: {
    read: p['leave.request.read'],
    create: p['leave.request.create'],
    update: p['leave.request.create'],
    delete: p['leave.request.create'],
  },
  scope: {
    entity: leaveRequests.legalEntityId,
    department: leaveRequests.departmentId,
    subject: leaveRequests.personId,
  },
});

export const cancellationsResource = defineResource({
  type: AUDIT.cancellation,
  table: leaveCancellations,
  permissions: {
    read: p['leave.request.read'],
    create: p['leave.request.create'],
    update: p['leave.request.create'],
    delete: p['leave.request.create'],
  },
  scope: {
    entity: leaveCancellations.legalEntityId,
    department: leaveCancellations.departmentId,
    subject: leaveCancellations.personId,
  },
});

export const adjustmentsResource = defineResource({
  type: AUDIT.adjustment,
  table: leaveAdjustments,
  permissions: {
    read: p['leave.adjustment.read'],
    create: p['leave.adjustment.request'],
    update: p['leave.adjustment.request'],
    delete: p['leave.adjustment.request'],
  },
  scope: {
    entity: leaveAdjustments.legalEntityId,
    department: leaveAdjustments.departmentId,
    subject: leaveAdjustments.personId,
  },
});

export const lossOfPayResource = defineResource({
  type: AUDIT.lossOfPay,
  table: leaveLossOfPay,
  permissions: {
    read: p['leave.lop.read'],
    create: p['leave.lop.manage'],
    update: p['leave.lop.manage'],
    delete: p['leave.lop.manage'],
  },
  scope: {
    entity: leaveLossOfPay.legalEntityId,
    department: leaveLossOfPay.departmentId,
    subject: leaveLossOfPay.personId,
  },
});
