import type { ScopedSession } from '@solarhr/core';
import type { JournalExtra } from './pure/journal';

/*
 * The seam through which another module adds entries to a locked run's journal (WP-37: the
 * month's gratuity provision). A source answers for one run with balanced entries; it is asked
 * every time the journal is built, so a recomputed provision shows in the next export.
 */

export interface JournalExtrasRun {
  id: string;
  kind: string;
  legalEntityId: string;
  periodFrom: string;
  payDate: string;
}

export interface JournalExtrasSource {
  key: string;
  load(s: ScopedSession, run: JournalExtrasRun): Promise<readonly JournalExtra[]>;
}

const sources = new Map<string, JournalExtrasSource>();

export function registerJournalExtras(source: JournalExtrasSource): void {
  sources.set(source.key, source);
}

export async function journalExtrasFor(
  s: ScopedSession,
  run: JournalExtrasRun,
): Promise<JournalExtra[]> {
  const out: JournalExtra[] = [];
  for (const source of [...sources.values()].sort((a, b) => (a.key < b.key ? -1 : 1)))
    out.push(...(await source.load(s, run)));
  return out;
}

export function resetJournalExtras(): void {
  sources.clear();
}
