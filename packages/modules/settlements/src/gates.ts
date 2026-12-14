import { ConflictError, type ScopedSession } from '@solarhr/core';

/*
 * Gates another module puts in front of a final settlement (WP-54: exit clearance). A blocked
 * settlement stays a draft that is computed and read as usual; it cannot be sent for verification,
 * verified or approved until the gate opens. Settlements imports no such module: each registers
 * itself, and the server and the worker assert at start-up that the ones they expect are there. A
 * gate is asked live at every step and never stored, so it opens the moment its reason is gone,
 * with no recompute. With no gate registered at all nothing goes forward: an import that was lost
 * must not open every settlement.
 *
 * LOCK ORDER (settlements and offboarding; both point here). Whoever holds two of these takes them
 * in this order, or two people acting at once deadlock:
 *   1. the approval request (the engine decides so: it locks the request, its handler the record);
 *   2. the settlement row;
 *   3. the exit case (a gate takes it `for share`, every writer of its clearance `for update`);
 *   4. its clearance item.
 * A gate asked with `lock` runs with the settlement row already locked and must hold its own facts
 * still until the transaction ends.
 *
 * DECIDED, not an omission: the asset register's own records are read and not locked. A clearance
 * opened again or a holding added beside an approval is what the late-recovery path is for
 * (late.ts).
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
  options: { lock: boolean },
) => Promise<SettlementBlock[]>;

const gates = new Map<string, SettlementGate>();
let noneExpected = false;

/** Registers a gate under `key` (registering again replaces it); returns how to take it away. */
export function registerSettlementGate(key: string, gate: SettlementGate): () => void {
  gates.set(key, gate);
  return () => {
    if (gates.get(key) === gate) gates.delete(key);
  };
}

/** For a process's start-up: stops it when a gate it relies on was never registered. */
export function requireSettlementGates(keys: readonly string[]): void {
  const missing = keys.filter((key) => !gates.has(key));
  if (missing.length > 0) throw new Error(`Settlement gates not registered: ${missing.join(', ')}`);
}

/** For tests of settlements alone, which run with no module in front of them: said explicitly. */
export function allowNoSettlementGates(allowed = true): void {
  if (process.env.NODE_ENV === 'production')
    throw new Error('allowNoSettlementGates is for tests only');
  noneExpected = allowed;
}

export async function settlementBlocks(
  s: ScopedSession,
  settlement: { personId: string; employmentId: string },
  options: { lock?: boolean } = {},
): Promise<SettlementBlock[]> {
  if (gates.size === 0) return noneExpected ? [] : [{ code: 'GATE_MISSING', href: null }];
  const out: SettlementBlock[] = [];
  for (const gate of gates.values())
    out.push(...(await gate(s, settlement, { lock: options.lock ?? false })));
  return out;
}

/** Asked on the way forward, with the settlement row locked by the caller. */
export async function refuseBlocked(
  s: ScopedSession,
  settlement: { personId: string; employmentId: string },
): Promise<void> {
  const blocks = await settlementBlocks(s, settlement, { lock: true });
  if (blocks.some((b) => b.code === 'GATE_MISSING'))
    throw new ConflictError('errors.settlements.gateMissing');
  if (blocks.length > 0) throw new ConflictError('errors.settlements.blocked');
}
