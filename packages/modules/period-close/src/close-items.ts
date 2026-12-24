import { ScopedSession, getFieldCipher } from '@solarhr/core';
import type { Check, CheckItem, CloseChecks } from './checks';
import type { PeriodState } from './state';

/*
 * Open items another module knows about and a period must not close over. A module registers a
 * source at start-up; each shows as a blocking check of its own, listing the people and dates it
 * returns. A source that cannot be run blocks the close and says so: it never passes silently.
 */

export interface CloseItemSource {
  /** The check's key, unique among checks. */
  key: string;
  /** Translation key whose `title` and `text` describe the check. */
  messageKey: string;
  /** The open items of these people between two dates. Called with the system session. */
  items(
    s: ScopedSession,
    query: { from: string; to: string; personIds: readonly string[] },
  ): Promise<readonly { personId: string; date: string | null; refId?: string }[]>;
}

/** The item kind of a source that failed. */
export const SOURCE_FAILED = 'source_failed';

const sources = new Map<string, CloseItemSource>();

/** Adds (or replaces) a source; the function returned takes it away again. */
export function registerCloseItemSource(source: CloseItemSource): () => void {
  sources.set(source.key, source);
  return () => {
    sources.delete(source.key);
  };
}

export const closeItemSourceKeys = (): string[] => [...sources.keys()];

async function checkOf(
  t: ScopedSession,
  state: PeriodState,
  source: CloseItemSource,
): Promise<Check> {
  const query = {
    from: state.period.fromDate,
    to: state.period.toDate,
    personIds: state.people.map((x) => x.personId),
  };
  let items: CheckItem[];
  try {
    // A savepoint, so that a source that fails leaves the rest of the checks able to run.
    const found = await t.tx.transaction((tx) =>
      source.items(new ScopedSession(tx, t.actor, getFieldCipher()), query),
    );
    items = found
      .filter((x) => state.personById.has(x.personId))
      .map((x) => ({
        personId: x.personId,
        personName: state.names.get(x.personId) ?? '',
        date: x.date,
        kind: source.key,
        refId: x.refId,
      }));
  } catch (error) {
    console.error(`[period-close] close item source ${source.key} failed`, (error as Error).name);
    items = [{ personId: '', personName: '', date: null, kind: SOURCE_FAILED }];
  }
  return {
    key: source.key,
    messageKey: source.messageKey,
    blocking: true,
    count: items.length,
    items: items.slice(0, 200),
  };
}

/** The checks with one more for each registered source, counted as blocking. */
export async function withCloseItems(
  t: ScopedSession,
  state: PeriodState,
  checks: CloseChecks,
): Promise<CloseChecks> {
  if (sources.size === 0) return checks;
  const added: Check[] = [];
  for (const source of sources.values()) added.push(await checkOf(t, state, source));
  const blocking = checks.blocking + added.reduce((n, c) => n + c.count, 0);
  return {
    ...checks,
    checks: [...checks.checks, ...added],
    blocking,
    canPrepare: blocking === 0 && checks.status === 'ready',
  };
}
