import { defineApprovalEntity } from '@solarhr/core';
import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerOpeningPaySource } from '@solarhr/module-payroll-run';
import { commitBatch, rejectBatch, reopenBatch } from './approval';
import { BATCH_ENTITY } from './constants';
import { openingPayPermissions as p } from './permissions';
import { openingPaySource } from './source';

let done = false;

/**
 * Declares the approval and gives the pay run its opening figures (idempotent). Every process that
 * computes pay must import this module, or a run would work out tax on part of a year.
 */
export function registerOpeningPayModule(): void {
  registerOpeningPaySource(openingPaySource);
  if (done) return;
  done = true;
  defineApprovalEntity({
    entityType: BATCH_ENTITY,
    subject: 'none',
    noSubjectReason:
      'One import covers many people; the approval itself refuses an approver who is one of them.',
    readPermission: p['opening_pay.read'],
    onApproved: ({ session, request }) => commitBatch(session, request.entityId),
    onRejected: ({ session, request }) => rejectBatch(session, request.entityId),
    onSentBack: ({ session, request }) => reopenBatch(session, request.entityId),
    onWithdrawn: ({ session, request }) => reopenBatch(session, request.entityId),
  });
}
