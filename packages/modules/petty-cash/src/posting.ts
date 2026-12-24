import { and, eq, gt, inArray, isNull, lt, max, or, sql } from '@solarhr/db/orm';
import {
  pettyCashChanges,
  pettyCashDayCloses,
  pettyCashSettings,
  pettyCashVouchers,
  sequenceFormats,
} from '@solarhr/db';
import { ConflictError, periodStartYear, type ScopedSession } from '@solarhr/core';
import { orgToday, type FloatRow } from './access';
import { AUDIT, VOUCHER_SEQUENCE_KIND, type VoucherSource, type VoucherType } from './constants';
import { voucherLabel } from './pure/cash';

/*
 * The one door into the ledger. The caller holds the float's row lock. The checks here give the
 * words a person reads; the database makes the same checks again and alone gives the voucher its
 * number and balance.
 */

export type VoucherRow = typeof pettyCashVouchers.$inferSelect;

export async function lastClosedDay(s: ScopedSession, floatId: string): Promise<string | null> {
  const [row] = await s.tx
    .select({ day: max(pettyCashDayCloses.day) })
    .from(pettyCashDayCloses)
    .where(
      and(eq(pettyCashDayCloses.orgId, s.actor.orgId), eq(pettyCashDayCloses.floatId, floatId)),
    );
  return row?.day ?? null;
}

/** The days with vouchers that are not closed yet, before `before`, oldest first. */
export async function openDays(
  s: ScopedSession,
  floatId: string,
  before?: string,
): Promise<string[]> {
  const closed = await lastClosedDay(s, floatId);
  const rows = await s.tx
    .selectDistinct({ day: pettyCashVouchers.postingDate })
    .from(pettyCashVouchers)
    .where(
      and(
        eq(pettyCashVouchers.orgId, s.actor.orgId),
        eq(pettyCashVouchers.floatId, floatId),
        closed ? gt(pettyCashVouchers.postingDate, closed) : undefined,
        before ? lt(pettyCashVouchers.postingDate, before) : undefined,
      ),
    )
    .orderBy(pettyCashVouchers.postingDate);
  return rows.map((r) => r.day);
}

export async function handoverOpen(s: ScopedSession, floatId: string): Promise<boolean> {
  const rows = await s.tx
    .select({ id: pettyCashChanges.id })
    .from(pettyCashChanges)
    .where(
      and(
        eq(pettyCashChanges.orgId, s.actor.orgId),
        eq(pettyCashChanges.floatId, floatId),
        eq(pettyCashChanges.kind, 'handover'),
        inArray(pettyCashChanges.status, ['signing', 'pending']),
      ),
    );
  return rows.length > 0;
}

export async function settingsNow(s: ScopedSession) {
  const [row] = await s.tx
    .select()
    .from(pettyCashSettings)
    .where(eq(pettyCashSettings.orgId, s.actor.orgId));
  if (!row) throw new ConflictError('errors.pettycash.noSettings');
  return row;
}

/**
 * First day of the financial year `date` falls in for a float opened now: the start month of the entity's (else the
 * organisation's) petty cash number format, the product's place for it.
 */
export async function yearStartOn(
  s: ScopedSession,
  legalEntityId: string | null,
  date: string,
): Promise<string> {
  const [format] = await s.tx
    .select({ month: sequenceFormats.yearStartMonth })
    .from(sequenceFormats)
    .where(
      and(
        eq(sequenceFormats.orgId, s.actor.orgId),
        eq(sequenceFormats.kind, VOUCHER_SEQUENCE_KIND),
        legalEntityId
          ? or(
              eq(sequenceFormats.legalEntityId, legalEntityId),
              isNull(sequenceFormats.legalEntityId),
            )
          : isNull(sequenceFormats.legalEntityId),
      ),
    )
    .orderBy(sql`${sequenceFormats.legalEntityId} nulls last`)
    .limit(1);
  if (!format) throw new ConflictError('errors.pettycash.noSettings');
  return yearStartFrom(format.month, date);
}

/** First day of the year of `date` when years start in `month` (a float keeps its own). */
export function yearStartFrom(month: number, date: string): string {
  return `${periodStartYear(date, month)}-${String(month).padStart(2, '0')}-01`;
}

/** Refuses, in words, what the database would refuse. */
export async function assertCanPost(
  s: ScopedSession,
  float: FloatRow,
  input: { today: string; type: VoucherType; amountPaise: bigint },
): Promise<void> {
  if (float.status !== 'active') throw new ConflictError('errors.pettycash.floatNotOpen');
  if (await handoverOpen(s, float.id)) throw new ConflictError('errors.pettycash.handoverOpen');
  const closed = await lastClosedDay(s, float.id);
  if (closed && input.today <= closed) throw new ConflictError('errors.pettycash.dayClosed');
  if ((await openDays(s, float.id, input.today)).length > 0) {
    throw new ConflictError('errors.pettycash.earlierDayOpen');
  }
  if (input.type === 'payment' && input.amountPaise > float.balancePaise) {
    throw new ConflictError('errors.pettycash.notEnoughCash');
  }
}

export interface NewVoucher {
  type: VoucherType;
  source: VoucherSource;
  party: string;
  purpose: string;
  amountPaise: bigint;
  txnDate?: string;
  categoryCode?: string | null;
  billNumber?: string | null;
  billSha256?: string | null;
  documentId?: string | null;
  projectCode?: string | null;
  costCentreCode?: string | null;
  draftId?: string | null;
  changeId?: string | null;
  replenishmentId?: string | null;
  reversesVoucherId?: string | null;
  reason?: string | null;
  flags?: VoucherRow['flags'];
  approvedBy?: string | null;
}

/** Posts one voucher today. The float must be locked by the caller. */
export async function insertVoucher(
  s: ScopedSession,
  float: FloatRow,
  input: NewVoucher,
): Promise<VoucherRow & { label: string }> {
  const today = await orgToday(s);
  await assertCanPost(s, float, { today, type: input.type, amountPaise: input.amountPaise });
  const [row] = await s.tx
    .insert(pettyCashVouchers)
    .values({
      ...input,
      orgId: s.actor.orgId,
      floatId: float.id,
      legalEntityId: float.legalEntityId,
      custodianPersonId: float.custodianPersonId,
      postingDate: today,
      txnDate: input.txnDate ?? today,
      postedBy: s.actor.userId!,
    })
    .returning();
  const label = voucherLabel(float.code, row!.fyLabel, row!.number);
  await s.audit({
    action: `pettycash.voucher.${input.source === 'reversal' ? 'reverse' : 'post'}`,
    entityType: AUDIT.voucher,
    entityId: row!.id,
    after: {
      number: label,
      type: row!.type,
      source: row!.source,
      amountPaise: row!.amountPaise.toString(),
      balanceAfterPaise: row!.balanceAfterPaise.toString(),
      postingDate: row!.postingDate,
      ...(input.reversesVoucherId ? { reverses: input.reversesVoucherId } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    },
  });
  return { ...row!, label };
}
