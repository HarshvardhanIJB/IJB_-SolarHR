import type { ScopedSession } from '@solarhr/core';
import { recoverySeal, SEAL } from './constants';
import { orgToday, trustedSession, unsealJson, unsealText } from './context';
import { employmentRecoveries } from './facts';
import type { SettlementRow, StoredInput } from './settlements';

/*
 * An asset clearance approved after a settlement's figures were fixed is carried by nobody (WP-54).
 * No money moves by itself: the settlement and the exit say so, payroll has a need for it, and
 * either the settlement goes back to draft (not yet paid) or the amount is recorded as due from the
 * person (paid). A draft needs none of this: it goes stale and is computed again.
 */

export interface LateAssetRecovery {
  lineId: string;
  clearanceId: string;
  label: string;
  /** When the clearance was approved, and the organisation's date of that. */
  approvedAt: Date;
  approvedOn: string;
  approvedBy: string | null;
  /** Once recorded, the amount kept then: a later change in the register changes nothing here. */
  amount: bigint;
  /** Recorded on the paid settlement as due from the person. */
  recorded: boolean;
}

const FIXED = ['verifying', 'verified', 'approved', 'paid'];

/**
 * Those recorded on the settlement, as recorded, and those still to deal with: recoveries of this
 * employment approved after the figures were computed and neither in them nor recorded.
 */
export async function lateAssetRecoveries(
  s: ScopedSession,
  row: SettlementRow,
): Promise<LateAssetRecovery[]> {
  const computedAt = row.computedAt;
  if (!FIXED.includes(row.status) || !row.inputEnc || !computedAt) return [];
  const lines = await employmentRecoveries(s, row);
  const kept = row.lateRecoveryLines ?? [];
  const out: LateAssetRecovery[] = [];
  for (const k of kept) {
    const line = lines.find((l) => l.lineId === k.lineId);
    const approvedAt = new Date(k.approvedAt);
    out.push({
      lineId: k.lineId,
      clearanceId: line?.clearanceId ?? '',
      label: line?.description ?? '',
      approvedAt,
      approvedOn: await orgToday(s, approvedAt),
      approvedBy: line?.approvedBy ?? null,
      amount: BigInt(await unsealText(s, recoverySeal(k.lineId), k.amountEnc)),
      recorded: true,
    });
  }
  const after = lines.filter(
    (l) =>
      l.approvedAt !== null &&
      l.approvedAt > computedAt &&
      !kept.some((k) => k.lineId === l.lineId),
  );
  if (after.length === 0) return out;
  const stored = await unsealJson<StoredInput>(trustedSession(s), SEAL.input, row.inputEnc);
  const carried = new Set((stored.assetRecoveries ?? []).map((a) => a.lineId));
  for (const line of after.filter((l) => !carried.has(l.lineId)))
    out.push({
      lineId: line.lineId,
      clearanceId: line.clearanceId,
      label: line.description,
      approvedAt: line.approvedAt!,
      approvedOn: await orgToday(s, line.approvedAt!),
      approvedBy: line.approvedBy,
      amount: line.amountPaise,
      recorded: false,
    });
  return out;
}
