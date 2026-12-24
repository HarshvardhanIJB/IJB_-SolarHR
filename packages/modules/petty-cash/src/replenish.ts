import { and, eq, inArray } from '@solarhr/db/orm';
import { pettyCashReplenishmentLines, pettyCashReplenishments } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { custodianFloat, isCustodian, lockFloat, mayManage, readableFloat } from './access';
import { AUDIT, REPLENISHMENT_ENTITY } from './constants';
import { assertWithinLimit, spentLines, sumOf, type SpentLine } from './limits';
import { insertVoucher } from './posting';

/*
 * A replenishment asks for what was spent since the last one: every payment not yet asked for, less
 * any cash the custodian took back and the reversals of payments already paid back. Another person
 * approves it; the custodian posts its receipt when the cash arrives.
 */

export type ReplenishmentRow = typeof pettyCashReplenishments.$inferSelect;

/** The vouchers not yet paid back. */
export async function unclaimed(s: ScopedSession, floatId: string): Promise<SpentLine[]> {
  await readableFloat(s, floatId);
  return spentLines(s, floatId);
}

export async function requestReplenishment(
  s: ScopedSession,
  floatId: string,
): Promise<ReplenishmentRow> {
  await readableFloat(s, floatId);
  const float = await lockFloat(s, floatId);
  if (!(await isCustodian(s, float)) && !(await mayManage(s, float))) {
    throw new AccessDeniedError();
  }
  if (float.status !== 'active') throw new ConflictError('errors.pettycash.floatNotOpen');
  const [open] = await s.tx
    .select({ id: pettyCashReplenishments.id })
    .from(pettyCashReplenishments)
    .where(
      and(
        eq(pettyCashReplenishments.orgId, s.actor.orgId),
        eq(pettyCashReplenishments.floatId, float.id),
        inArray(pettyCashReplenishments.status, ['requested', 'approved']),
      ),
    );
  if (open) throw new ConflictError('errors.pettycash.replenishmentOpen');
  const lines = await unclaimed(s, float.id);
  const amountPaise = sumOf(lines);
  if (amountPaise <= 0n) throw new ConflictError('errors.pettycash.nothingSpent');
  const [row] = await s.tx
    .insert(pettyCashReplenishments)
    .values({
      orgId: s.actor.orgId,
      floatId: float.id,
      legalEntityId: float.legalEntityId,
      custodianPersonId: float.custodianPersonId,
      amountPaise,
      requestedBy: s.actor.userId!,
    })
    .returning();
  await s.tx.insert(pettyCashReplenishmentLines).values(
    lines.map((l) => ({
      orgId: s.actor.orgId,
      replenishmentId: row!.id,
      voucherId: l.voucher.id,
      amountPaise: l.amountPaise,
    })),
  );
  const request = await submitForApproval(s, {
    entityType: REPLENISHMENT_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Petty cash ${float.code}: replenishment`,
    facts: {
      amountPaise,
      legalEntityId: float.legalEntityId,
      subjectId: float.custodianPersonId,
    },
  });
  await s.tx
    .update(pettyCashReplenishments)
    .set({ approvalRequestId: request.id })
    .where(eq(pettyCashReplenishments.id, row!.id));
  await s.audit({
    action: 'pettycash.replenishment.request',
    entityType: AUDIT.replenishment,
    entityId: row!.id,
    after: { floatId: float.id, amountPaise: amountPaise.toString(), vouchers: lines.length },
  });
  return { ...row!, approvalRequestId: request.id };
}

/** The custodian confirms the cash arrived: its receipt voucher is posted. */
export async function receiveReplenishment(s: ScopedSession, replenishmentId: string) {
  const [found] = await s.tx
    .select()
    .from(pettyCashReplenishments)
    .where(
      and(
        eq(pettyCashReplenishments.orgId, s.actor.orgId),
        eq(pettyCashReplenishments.id, replenishmentId),
      ),
    );
  if (!found) throw new NotFoundError('errors.pettycash.notFound');
  const float = await custodianFloat(s, found.floatId);
  const [row] = await s.tx
    .select()
    .from(pettyCashReplenishments)
    .where(eq(pettyCashReplenishments.id, replenishmentId))
    .for('update');
  if (row!.status !== 'approved') throw new ConflictError('errors.pettycash.notApproved');
  await assertWithinLimit(s, float);
  const voucher = await insertVoucher(s, float, {
    type: 'receipt',
    source: 'replenishment',
    party: 'Accounts',
    purpose: 'Replenishment',
    amountPaise: row!.amountPaise,
    replenishmentId: row!.id,
    approvedBy: row!.decidedBy,
  });
  await s.tx
    .update(pettyCashReplenishments)
    .set({
      status: 'received',
      receiptVoucherId: voucher.id,
      receivedBy: s.actor.userId,
      receivedAt: new Date(),
    })
    .where(eq(pettyCashReplenishments.id, row!.id));
  await s.audit({
    action: 'pettycash.replenishment.receive',
    entityType: AUDIT.replenishment,
    entityId: row!.id,
    after: { voucher: voucher.label, amountPaise: row!.amountPaise.toString() },
  });
  return voucher;
}
