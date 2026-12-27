import type { ScopedSession } from '@solarhr/core';
import type { KitRow } from './render';

/*
 * What other modules know that a form can print (the joining report's date and time, the assets
 * handed over). A module that sits above onboarding registers a source once, at import; it is
 * given a system session on the same transaction, after the caller's access to the case was
 * checked, and returns values and rows. It never writes.
 */

export interface KitSubject {
  caseId: string;
  personId: string;
}

export interface KitSourceData {
  values?: Record<string, string | null>;
  rows?: Record<string, KitRow[]>;
}

export type KitSource = (s: ScopedSession, subject: KitSubject) => Promise<KitSourceData>;

const sources = new Map<string, KitSource>();

/** Registering the same name again replaces it (a module imported twice stays one source). */
export function registerKitSource(name: string, source: KitSource): void {
  sources.set(name, source);
}

/** The names registered so far: a test of each composition asks for the ones it must have. */
export const kitSourceNames = (): string[] => [...sources.keys()].sort();

/** Who has an exit clearance open or done: whose return line may be waiting for a signature. */
export type LeavingSource = (s: ScopedSession) => Promise<string[]>;

let leavingSource: LeavingSource | null = null;

export function registerLeavingPeople(source: LeavingSource): void {
  leavingSource = source;
}

export const readLeavingPeople = async (s: ScopedSession): Promise<string[]> =>
  leavingSource ? leavingSource(s) : [];

export async function readKitSources(
  s: ScopedSession,
  subject: KitSubject,
): Promise<KitSourceData> {
  const out: Required<KitSourceData> = { values: {}, rows: {} };
  for (const source of sources.values()) {
    const data = await source(s, subject);
    Object.assign(out.values, data.values ?? {});
    Object.assign(out.rows, data.rows ?? {});
  }
  return out;
}
