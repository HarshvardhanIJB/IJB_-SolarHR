import {
  expenseBills,
  expenseClaimEvents,
  expenseClaims,
  expenseDimensions,
  expenseLedgerMappings,
  expensePaymentBatches,
  expensePayments,
  expensePayrollLinks,
  expenseVouchers,
} from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { expensePermissions as p } from './permissions';
import { AUDIT } from './constants';

/*
 * Scoped resources. Person-keyed rows are scoped by `person_id` (the subject resolver returns person
 * ids for self and team) and by the legal entity and department copied onto the row. Reference data
 * (categories, mapping) is readable organisation-wide with its read permission.
 */

export const dimensionsResource = defineResource({
  type: AUDIT.dimension,
  table: expenseDimensions,
  permissions: {
    read: p['expenses.settings.read'],
    create: p['expenses.settings.manage'],
    update: p['expenses.settings.manage'],
    delete: p['expenses.settings.manage'],
  },
  scope: {},
  orgWideRead: true,
});

export const mappingsResource = defineResource({
  type: AUDIT.mapping,
  table: expenseLedgerMappings,
  permissions: {
    read: p['expenses.settings.read'],
    create: p['expenses.settings.manage'],
    update: p['expenses.settings.manage'],
    delete: p['expenses.settings.manage'],
  },
  scope: {},
  orgWideRead: true,
});

const claimScope = {
  entity: expenseClaims.legalEntityId,
  department: expenseClaims.departmentId,
  subject: expenseClaims.personId,
};

export const claimsResource = defineResource({
  type: AUDIT.claim,
  table: expenseClaims,
  permissions: {
    read: p['expenses.claim.read'],
    create: p['expenses.claim.create'],
    update: p['expenses.claim.create'],
    delete: p['expenses.claim.create'],
  },
  scope: claimScope,
});

export const billsResource = defineResource({
  type: AUDIT.bill,
  table: expenseBills,
  permissions: {
    read: p['expenses.claim.read'],
    create: p['expenses.claim.create'],
    update: p['expenses.claim.create'],
    delete: p['expenses.claim.create'],
  },
  scope: {
    entity: expenseBills.legalEntityId,
    department: expenseBills.departmentId,
    subject: expenseBills.personId,
  },
});

export const eventsResource = defineResource({
  type: AUDIT.claim,
  table: expenseClaimEvents,
  permissions: {
    read: p['expenses.claim.read'],
    create: p['expenses.claim.create'],
    update: p['expenses.claim.create'],
    delete: p['expenses.claim.create'],
  },
  scope: { subject: expenseClaimEvents.personId },
});

export const paymentsResource = defineResource({
  type: AUDIT.payment,
  table: expensePayments,
  permissions: {
    read: p['expenses.claim.read'],
    create: p['expenses.claim.pay'],
    update: p['expenses.claim.pay'],
    delete: p['expenses.claim.pay'],
  },
  scope: {
    entity: expensePayments.legalEntityId,
    department: expensePayments.departmentId,
    subject: expensePayments.personId,
  },
});

export const batchesResource = defineResource({
  type: AUDIT.payment,
  table: expensePaymentBatches,
  permissions: {
    read: p['expenses.claim.pay'],
    create: p['expenses.claim.pay'],
    update: p['expenses.claim.pay'],
    delete: p['expenses.claim.pay'],
  },
  scope: { entity: expensePaymentBatches.legalEntityId },
});

export const vouchersResource = defineResource({
  type: AUDIT.voucher,
  table: expenseVouchers,
  permissions: {
    read: p['expenses.claim.read'],
    create: p['expenses.claim.read'],
    update: p['expenses.claim.read'],
    delete: p['expenses.claim.read'],
  },
  scope: {
    entity: expenseVouchers.legalEntityId,
    department: expenseVouchers.departmentId,
    subject: expenseVouchers.personId,
  },
});

export const linksResource = defineResource({
  type: AUDIT.payment,
  table: expensePayrollLinks,
  permissions: {
    read: p['expenses.claim.pay'],
    create: p['expenses.claim.pay'],
    update: p['expenses.claim.pay'],
    delete: p['expenses.claim.pay'],
  },
  scope: { subject: expensePayrollLinks.personId },
});
