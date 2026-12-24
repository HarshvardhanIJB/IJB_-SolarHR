import type { CostFact } from './model';
import type { TimeRow } from './time';

/*
 * Cost per hire (REC-14): every cost recorded on the requisitions filled in the period, divided by
 * those hires (the same rows as time to fill). A hire with no cost recorded counts as ₹0, and the
 * screen says how many there are. Money is integer paise; the average is rounded half up.
 */

export const COST_KINDS = ['agency_fee', 'job_board', 'referral_bonus'] as const;
export type CostKind = (typeof COST_KINDS)[number];

export interface CostRow {
  requisitionId: string;
  applicationId: string;
  filledOn: string;
  costPaise: bigint;
  entries: number;
  /** The same cost, split by kind (only the kinds that have an entry). */
  byKind: Record<string, bigint>;
}

export interface CostMeasure {
  perHirePaise: bigint | null;
  totalPaise: bigint;
  withoutCost: number;
  byKind: { kind: string; totalPaise: bigint }[];
  rows: CostRow[];
}

export function costPerHire(hires: readonly TimeRow[], costs: readonly CostFact[]): CostMeasure {
  const filled = new Set(hires.map((h) => h.requisitionId));
  const counted = costs.filter((c) => filled.has(c.requisitionId));
  const rows = hires.map((h): CostRow => {
    const own = counted.filter((c) => c.requisitionId === h.requisitionId);
    return {
      requisitionId: h.requisitionId,
      applicationId: h.applicationId,
      filledOn: h.endedOn,
      costPaise: own.reduce((sum, c) => sum + c.amountPaise, 0n),
      entries: own.length,
      byKind: own.reduce<Record<string, bigint>>(
        (sums, c) => ({ ...sums, [c.kind]: (sums[c.kind] ?? 0n) + c.amountPaise }),
        {},
      ),
    };
  });
  const totalPaise = rows.reduce((sum, r) => sum + r.costPaise, 0n);
  const count = BigInt(rows.length);
  return {
    perHirePaise: count === 0n ? null : (totalPaise * 2n + count) / (count * 2n),
    totalPaise,
    withoutCost: rows.filter((r) => r.entries === 0).length,
    byKind: COST_KINDS.map((kind) => ({
      kind,
      totalPaise: counted.reduce((sum, c) => (c.kind === kind ? sum + c.amountPaise : sum), 0n),
    })),
    rows,
  };
}
