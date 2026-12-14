import { assetRecoveriesFor } from '@solarhr/module-assets';
import type { ScopedSession } from '@solarhr/core';
import { SEAL } from './constants';
import { delegated, orgToday, trustedSession, unsealJson } from './context';
import type { SettlementRow, StoredInput } from './settlements';

/*
 * An asset clearance approved after a settlement left its draft is carried by nobody (WP-54). No
 * money moves by itself: the settlement and the exit say so, payroll has a need for it, and either
 * the settlement goes back to draft (not yet paid) or the amount is recorded as due from the person
 * (paid). A draft needs none of this: it goes stale and is computed again.
 */

export interface LateAssetRecovery {
  lineId: string;
  label: string;
  /** The organisation's date the clearance was approved. */
  approvedOn: string;
  amount: bigint;
  /** Recorded on the paid settlement as due from the person. */
  recorded: boolean;
}

const FIXED = ['verifying', 'verified', 'approved', 'paid'];

/** The approved asset recoveries of the person that these fixed figures do not contain. */
export async function lateAssetRecoveries(
  s: ScopedSession,
  row: SettlementRow,
): Promise<LateAssetRecovery[]> {
  if (!FIXED.includes(row.status) || !row.inputEnc) return [];
  const lines = await assetRecoveriesFor(delegated(s, ['assets.recovery.read']), {
    personId: row.personId,
  });
  if (lines.length === 0) return [];
  const stored = await unsealJson<StoredInput>(trustedSession(s), SEAL.input, row.inputEnc);
  const carried = new Set((stored.assetRecoveries ?? []).map((a) => a.lineId));
  const recorded = new Set(row.lateRecoveryLines ?? []);
  const out: LateAssetRecovery[] = [];
  for (const line of lines.filter((l) => !carried.has(l.lineId)))
    out.push({
      lineId: line.lineId,
      label: line.description,
      approvedOn: await orgToday(s, line.approvedAt ?? undefined),
      amount: line.amountPaise,
      recorded: recorded.has(line.lineId),
    });
  return out;
}
