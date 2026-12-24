import { and, eq, inArray, isNull } from '@solarhr/db/orm';
import {
  pettyCashChanges,
  pettyCashReplenishmentLines,
  pettyCashReplenishments,
  pettyCashVouchers,
} from '@solarhr/db';
import { ValidationError, type ScopedSession } from '@solarhr/core';
import type { FloatRow } from './access';
import type { VoucherRow } from './posting';

/*
 * What a float holds, is owed and has on the way. Together they never pass its limit: that is what
 * stops the same spend being funded twice, and a lowered limit being overrun by cash already asked
 * for. It is checked when cash is asked, when it is approved and when it is received. Callers hold
 * the float's row lock; reading rights are theirs to check.
 */

export interface SpentLine {
  voucher: VoucherRow;
  /** Signed: a reversal, or cash the custodian took back, counts against. */
  amountPaise: bigint;
}

/** What was spent and not yet asked to be replenished. */
export async function spentLines(s: ScopedSession, floatId: string): Promise<SpentLine[]> {
  const vouchers = await s.tx
    .select()
    .from(pettyCashVouchers)
    .where(and(eq(pettyCashVouchers.orgId, s.actor.orgId), eq(pettyCashVouchers.floatId, floatId)))
    .orderBy(pettyCashVouchers.seq);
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

export const sumOf = (lines: readonly SpentLine[]): bigint =>
  lines.reduce((sum, l) => sum + l.amountPaise, 0n);

/** Cash in the box, spent and not yet asked for, asked and not yet received. */
export async function committedPaise(s: ScopedSession, float: FloatRow): Promise<bigint> {
  const spent = sumOf(await spentLines(s, float.id));
  const asked = await s.tx
    .select({ amount: pettyCashReplenishments.amountPaise })
    .from(pettyCashReplenishments)
    .where(
      and(
        eq(pettyCashReplenishments.orgId, s.actor.orgId),
        eq(pettyCashReplenishments.floatId, float.id),
        inArray(pettyCashReplenishments.status, ['requested', 'approved']),
      ),
    );
  const coming = await s.tx
    .select({ amount: pettyCashChanges.amountPaise })
    .from(pettyCashChanges)
    .where(
      and(
        eq(pettyCashChanges.orgId, s.actor.orgId),
        eq(pettyCashChanges.floatId, float.id),
        inArray(pettyCashChanges.kind, ['open', 'topup']),
        inArray(pettyCashChanges.status, ['pending', 'approved']),
        isNull(pettyCashChanges.receivedAt),
      ),
    );
  return [...asked, ...coming].reduce((sum, r) => sum + r.amount!, float.balancePaise + spent);
}

/** Refuses when what the float holds, is owed and has on the way passes `limitPaise`. */
export async function assertWithinLimit(
  s: ScopedSession,
  float: FloatRow,
  input: { adding?: bigint; limitPaise?: bigint; code?: string } = {},
): Promise<void> {
  const committed = (await committedPaise(s, float)) + (input.adding ?? 0n);
  if (committed > (input.limitPaise ?? float.limitPaise)) {
    throw new ValidationError(input.code ?? 'errors.pettycash.overFloatLimit');
  }
}
