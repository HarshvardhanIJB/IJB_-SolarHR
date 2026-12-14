import { ConflictError, type ScopedSession } from '@solarhr/core';

/*
 * Gates another module puts in front of a final settlement (WP-54: exit clearance). A blocked
 * settlement stays a draft that is computed and read as usual; it cannot be sent for verification,
 * verified or approved until the gate opens. Settlements imports no such module: each registers
 * itself. A gate is asked live at every step and never stored, so it opens the moment its reason is
 * gone, with no recompute.
 */

export interface SettlementBlock {
  /** Worded in `settlements.block.<code>`. */
  code: string;
  /** The screen where the reason is settled. */
  href: string | null;
}

export type SettlementGate = (
  s: ScopedSession,
  settlement: { personId: string; employmentId: string },
) => Promise<SettlementBlock[]>;

const gates = new Map<string, SettlementGate>();

/** Registers a gate under `key` (registering again replaces it); returns how to take it away. */
export function registerSettlementGate(key: string, gate: SettlementGate): () => void {
  gates.set(key, gate);
  return () => {
    if (gates.get(key) === gate) gates.delete(key);
  };
}

export async function settlementBlocks(
  s: ScopedSession,
  settlement: { personId: string; employmentId: string },
): Promise<SettlementBlock[]> {
  const out: SettlementBlock[] = [];
  for (const gate of gates.values()) out.push(...(await gate(s, settlement)));
  return out;
}

export async function refuseBlocked(
  s: ScopedSession,
  settlement: { personId: string; employmentId: string },
): Promise<void> {
  if ((await settlementBlocks(s, settlement)).length > 0)
    throw new ConflictError('errors.settlements.blocked');
}
