import { and, eq, inArray } from '@solarhr/db/orm';
import {
  pettyCashReplenishmentLines,
  pettyCashReplenishments,
  pettyCashVouchers,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { custodianFloat, isCustodian, lockFloat, mayManage, readableFloat } from './access';
import { AUDIT, REPLENISHMENT_ENTITY } from './constants';
import { insertVoucher, type VoucherRow } from './posting';

/*
 * A replenishment asks for what was spent since the last one: every payment not yet asked for, less
 * any cash the custodian took back and the reversals of payments already paid back. Another person
 * approves it; the custodian posts its receipt when the cash arrives.
 */

export type ReplenishmentRow = typeof pettyCashReplenishments.$inferSelect;

export interface SpentLine {
  voucher: VoucherRow;
  /** Signed: a reversal counts against. */
  amountPaise: bigint;
}

/** The vouchers not yet paid back. */
export async function unclaimed(s: ScopedSession, floatId: string): Promise<SpentLine[]> {
  await readableFloat(s, floatId);
  const vouchers = await s.tx
    .select()
    .from(pettyCashVouchers)
    .where(and(eq(pettyCashVouchers.orgId, s.actor.orgId), eq(pettyCashVouchers.floatId, floatId)))
    .orderBy(pettyCashVouchers.fyStart, pettyCashVouchers.number);
  if (vouchers.length === 0) return [];
  const claimed = new Set(
    (
      await s.tx
        .select({ id: pettyCashReplenishmentLines.voucherId })
        .from(pettyCashReplenishmentLines)
        .where(
          and(
            eq(pettyCashReplenishmentLines.orgId, s.actor.orgId),
            eq(pettyCashReplenishmentLines.live, true),
            inArray(
              pettyCashReplenishmentLines.voucherId,
              vouchers.map((v) => v.id),
            ),
          ),
        )
    ).map((r) => r.id),
  );
  const reversed = new Set(vouchers.map((v) => v.reversesVoucherId).filter(Boolean));
  const lines: SpentLine[] = [];
  for (const voucher of vouchers) {
    if (claimed.has(voucher.id)) continue;
    // Payments count, cash the custodian took back counts against. A voucher cancelled before it
    // was ever asked for counts for nothing, nor does its reversal.
    const counts =
      (voucher.source === 'manual' && !reversed.has(voucher.id)) ||
      (voucher.source === 'reversal' && claimed.has(voucher.reversesVoucherId!));
    if (!counts) continue;
    const amountPaise = voucher.type === 'payment' ? voucher.amountPaise : -voucher.amountPaise;
    lines.push({ voucher, amountPaise });
  }
  return lines;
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
  const amountPaise = lines.reduce((sum, l) => sum + l.amountPaise, 0n);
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
