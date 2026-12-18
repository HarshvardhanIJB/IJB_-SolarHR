import {
  travelBillFacts,
  travelEvents,
  travelLegs,
  travelPayments,
  travelPayrollLinks,
  travelSettlements,
  travelTrips,
} from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { travelPermissions as p } from './permissions';
import { AUDIT } from './constants';

/*
 * Scoped resources. Person-keyed rows are scoped by `person_id` (the subject resolver returns person
 * ids for self and team) and by the legal entity and department copied onto the row.
 */

export const tripsResource = defineResource({
  type: AUDIT.trip,
  table: travelTrips,
  permissions: {
    read: p['travel.trip.read'],
    create: p['travel.trip.create'],
    update: p['travel.trip.create'],
    delete: p['travel.trip.create'],
  },
  scope: {
    entity: travelTrips.legalEntityId,
    department: travelTrips.departmentId,
    subject: travelTrips.personId,
  },
});

export const legsResource = defineResource({
  type: AUDIT.leg,
  table: travelLegs,
  permissions: {
    read: p['travel.trip.read'],
    create: p['travel.trip.create'],
    update: p['travel.trip.create'],
    delete: p['travel.trip.create'],
  },
  scope: {
    entity: travelLegs.legalEntityId,
    department: travelLegs.departmentId,
    subject: travelLegs.personId,
  },
});

export const eventsResource = defineResource({
  type: AUDIT.trip,
  table: travelEvents,
  permissions: {
    read: p['travel.trip.read'],
    create: p['travel.trip.create'],
    update: p['travel.trip.create'],
    delete: p['travel.trip.create'],
  },
  scope: { subject: travelEvents.personId },
});

export const paymentsResource = defineResource({
  type: AUDIT.payment,
  table: travelPayments,
  permissions: {
    read: p['travel.trip.read'],
    create: p['travel.payment.record'],
    update: p['travel.payment.record'],
    delete: p['travel.payment.record'],
  },
  scope: {
    entity: travelPayments.legalEntityId,
    department: travelPayments.departmentId,
    subject: travelPayments.personId,
  },
});

export const settlementsResource = defineResource({
  type: AUDIT.settlement,
  table: travelSettlements,
  permissions: {
    read: p['travel.trip.read'],
    create: p['travel.payment.record'],
    update: p['travel.payment.record'],
    delete: p['travel.payment.record'],
  },
  scope: {
    entity: travelSettlements.legalEntityId,
    department: travelSettlements.departmentId,
    subject: travelSettlements.personId,
  },
});

export const factsResource = defineResource({
  type: AUDIT.facts,
  table: travelBillFacts,
  permissions: {
    read: p['travel.trip.read'],
    create: p['travel.trip.create'],
    update: p['travel.trip.create'],
    delete: p['travel.trip.create'],
  },
  scope: { subject: travelBillFacts.personId },
});

export const linksResource = defineResource({
  type: AUDIT.payment,
  table: travelPayrollLinks,
  permissions: {
    read: p['travel.payment.record'],
    create: p['travel.payment.record'],
    update: p['travel.payment.record'],
    delete: p['travel.payment.record'],
  },
  scope: { subject: travelPayrollLinks.personId },
});
