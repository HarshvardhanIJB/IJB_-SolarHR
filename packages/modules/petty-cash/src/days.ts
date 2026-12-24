import { and, desc, eq, gt, lt } from '@solarhr/db/orm';
import { pettyCashDayCloses, pettyCashVouchers, type PettyDenominations } from '@solarhr/db';
import {
  ConflictError,
  ValidationError,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { custodianFloat, orgToday, readableFloat } from './access';
import { AUDIT, DENOMINATIONS, VARIANCE_ENTITY } from './constants';
import { lastClosedDay, openDays } from './posting';
import { countedPaise } from './pure/cash';

/*
 * The daily close against a physical count. Days are closed in order; a closed day takes no
 * voucher; the difference between the count and the book is stored as it is and, above the
 * threshold, looked at by a second person.
 */

export type DayCloseRow = typeof pettyCashDayCloses.$inferSelect;

export interface DayTotals {
  day: string;
  openingPaise: bigint;
  receiptsPaise: bigint;
  paymentsPaise: bigint;
  closingPaise: bigint;
}

async function totalsOf(s: ScopedSession, floatId: string, day: string): Promise<DayTotals> {
  const own = and(
    eq(pettyCashVouchers.orgId, s.actor.orgId),
    eq(pettyCashVouchers.floatId, floatId),
  );
  const [before] = await s.tx
    .select({ balance: pettyCashVouchers.balanceAfterPaise })
    .from(pettyCashVouchers)
    .where(and(own, lt(pettyCashVouchers.postingDate, day)))
    .orderBy(desc(pettyCashVouchers.fyStart), desc(pettyCashVouchers.number))
    .limit(1);
  const rows = await s.tx
    .select({ type: pettyCashVouchers.type, amount: pettyCashVouchers.amountPaise })
    .from(pettyCashVouchers)
    .where(and(own, eq(pettyCashVouchers.postingDate, day)));
  const sum = (type: string) =>
    rows.filter((r) => r.type === type).reduce((acc, r) => acc + r.amount, 0n);
  const openingPaise = before?.balance ?? 0n;
  const receiptsPaise = sum('receipt');
  const paymentsPaise = sum('payment');
  return {
    day,
    openingPaise,
    receiptsPaise,
    paymentsPaise,
    closingPaise: openingPaise + receiptsPaise - paymentsPaise,
  };
}

/** The day the custodian would close next: the oldest open one, else today; null when done. */
export async function dayToClose(s: ScopedSession, floatId: string): Promise<DayTotals | null> {
  await readableFloat(s, floatId);
  const today = await orgToday(s);
  const open = await openDays(s, floatId);
  const day = open[0] ?? ((await lastClosedDay(s, floatId)) === today ? null : today);
  return day ? totalsOf(s, floatId, day) : null;
}

export interface CloseDayInput {
  floatId: string;
  day: string;
  denominations: PettyDenominations;
  reason?: string | null | undefined;
}

export function checkDenominations(denominations: PettyDenominations): PettyDenominations {
  const faces = new Set<string>(DENOMINATIONS.map(String));
  const clean: PettyDenominations = {};
  for (const [face, count] of Object.entries(denominations)) {
    if (!faces.has(face) || !Number.isInteger(count) || count < 0 || count > 100_000) {
      throw new ValidationError('errors.pettycash.badCount');
    }
    if (count > 0) clean[face] = count;
  }
  return clean;
}

export async function closeDay(s: ScopedSession, input: CloseDayInput): Promise<DayCloseRow> {
  const float = await custodianFloat(s, input.floatId);
  const today = await orgToday(s);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day) || input.day > today) {
    throw new ValidationError('errors.pettycash.badDate');
  }
  const closed = await lastClosedDay(s, float.id);
  if (closed && input.day <= closed) throw new ConflictError('errors.pettycash.dayClosed');
  const [later] = await s.tx
    .select({ id: pettyCashVouchers.id })
    .from(pettyCashVouchers)
    .where(
      and(
        eq(pettyCashVouchers.orgId, s.actor.orgId),
        eq(pettyCashVouchers.floatId, float.id),
        gt(pettyCashVouchers.postingDate, input.day),
      ),
    )
    .limit(1);
  if (later) throw new ConflictError('errors.pettycash.dayOutOfOrder');
  if ((await openDays(s, float.id, input.day)).length > 0) {
    throw new ConflictError('errors.pettycash.earlierDayOpen');
  }
  const denominations = checkDenominations(input.denominations);
  const totals = await totalsOf(s, float.id, input.day);
  const reason = input.reason?.trim() || null;
  if (countedPaise(denominations) !== totals.closingPaise && (reason?.length ?? 0) < 5) {
    throw new ValidationError('errors.pettycash.reasonNeeded');
  }
  if ((reason?.length ?? 0) > 500) throw new ValidationError('errors.pettycash.reasonLength');
  const [row] = await s.tx
    .insert(pettyCashDayCloses)
    .values({
      orgId: s.actor.orgId,
      floatId: float.id,
      legalEntityId: float.legalEntityId,
      custodianPersonId: float.custodianPersonId,
      day: input.day,
      denominations,
      reason,
      closedBy: s.actor.userId!,
    })
    .returning();
  await s.audit({
    action: 'pettycash.day.close',
    entityType: AUDIT.day,
    entityId: row!.id,
    after: {
      floatId: float.id,
      day: row!.day,
      closingPaise: row!.closingPaise.toString(),
      countedPaise: row!.countedPaise.toString(),
      variancePaise: row!.variancePaise.toString(),
      ...(reason ? { reason } : {}),
    },
  });
  if (row!.reviewStatus !== 'pending') return row!;
  const request = await submitForApproval(s, {
    entityType: VARIANCE_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Petty cash ${float.code}: count difference on ${row!.day}`,
    facts: {
      amountPaise: row!.variancePaise < 0n ? -row!.variancePaise : row!.variancePaise,
      legalEntityId: float.legalEntityId,
      subjectId: float.custodianPersonId,
    },
  });
  const [linked] = await s.tx
    .update(pettyCashDayCloses)
    .set({ approvalRequestId: request.id })
    .where(eq(pettyCashDayCloses.id, row!.id))
    .returning();
  return linked!;
}
