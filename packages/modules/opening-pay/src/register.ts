import { defineApprovalEntity } from '@solarhr/core';
import { sql } from '@solarhr/db/orm';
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
    // About everyone in the import: none of them is given it to approve. Where that leaves nobody
    // of payroll, the engine's fallback takes it.
    subject: 'optional',
    currentSubjects: async (s, request) => {
      const { rows } = await s.tx.execute<{ person_id: string }>(
        sql`select person_id from opening_pay_batch_people(${s.actor.orgId}::uuid, ${request.entityId}::uuid)`,
      );
      return rows.map((r) => r.person_id);
    },
    readPermission: p['opening_pay.figures.read'],
    onApproved: ({ session, request }) => commitBatch(session, request.entityId),
    onRejected: ({ session, request }) => rejectBatch(session, request.entityId),
    onSentBack: ({ session, request }) => reopenBatch(session, request.entityId),
    onWithdrawn: ({ session, request }) => reopenBatch(session, request.entityId),
  });
}
