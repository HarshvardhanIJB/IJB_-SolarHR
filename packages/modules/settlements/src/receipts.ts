import { and, asc, eq } from '@solarhr/db/orm';
import { settlementEvents } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { recoverySeal, SEAL } from './constants';
import { trustedSession, unsealJson, unsealText } from './context';
import type { SettlementRow } from './settlements';
import type { SettlementResult } from '@solarhr/payroll';

/*
 * What a person still owes on a settlement: what its figures could not deduct, plus the late asset
 * recoveries recorded on it, less what has been received. Every receipt is kept as its own event
 * (date, reference, who, sealed amount), so recording a late line never loses one and nothing is
 * collected twice.
 */

export interface Receipt {
  receivedOn: string;
  reference: string;
  by: string | null;
  amount: bigint;
}

export async function recoveryAccount(
  s: ScopedSession,
  row: SettlementRow,
): Promise<{ due: bigint; receipts: Receipt[] }> {
  const t = trustedSession(s);
  const base = row.resultEnc
    ? (await unsealJson<SettlementResult>(t, SEAL.result, row.resultEnc)).totals.recoverable
    : 0n;
  let late = 0n;
  for (const line of row.lateRecoveryLines ?? [])
    late += BigInt(await unsealText(s, recoverySeal(line.lineId), line.amountEnc));
  const events = await t.tx
    .select()
    .from(settlementEvents)
    .where(
      and(
        eq(settlementEvents.orgId, s.actor.orgId),
        eq(settlementEvents.settlementId, row.id),
        eq(settlementEvents.action, 'recovered'),
      ),
    )
    .orderBy(asc(settlementEvents.at));
  const receipts: Receipt[] = [];
  for (const e of events)
    if (e.amountEnc && e.receivedOn)
      receipts.push({
        receivedOn: e.receivedOn,
        reference: e.comment ?? '',
        by: e.actorId,
        amount: BigInt(await unsealText(s, recoverySeal(row.id), e.amountEnc)),
      });
  // A receipt recorded before amounts were kept covered what the figures left to recover.
  const received =
    receipts.length > 0
      ? receipts.reduce((sum, r) => sum + r.amount, 0n)
      : row.recoveredOn
        ? base
        : 0n;
  const due = base + late - received;
  return { due: due > 0n ? due : 0n, receipts };
}
