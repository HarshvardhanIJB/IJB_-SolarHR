import type { ScopedSession } from '@solarhr/core';
import { RuleRefusedError } from './errors';

/*
 * A module can close its own rule pack to publishing, for instance while the company has switched
 * the thing it governs off. The gate answers with the reason's message key, or null when open.
 * It is asked wherever a version would be sent for approval or become approved; reading a pack and
 * the versions already published stay as they are.
 */

type PackGate = (s: ScopedSession) => Promise<string | null>;

const gates = new Map<string, PackGate>();

/** Registered by the module that owns the pack, at import. */
export function registerPackGate(packKey: string, gate: PackGate): void {
  gates.set(packKey, gate);
}

export async function assertPackOpen(s: ScopedSession, packKey: string): Promise<void> {
  const refusal = await gates.get(packKey)?.(s);
  if (refusal) throw new RuleRefusedError(refusal);
}
