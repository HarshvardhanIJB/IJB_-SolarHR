import { and, inArray } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { ScopedSession, getFieldCipher } from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { can } from './context';
import type { Check, CheckItem, CloseChecks } from './checks';
import type { PeriodState } from './state';

/*
 * Open items another module knows about and a period must not close over. A module registers a
 * source at start-up; each shows as a blocking check of its own, listing the people and dates it
 * returns. A source that cannot be run blocks the close and says so: it never passes silently.
 * The count is the same for everyone; a source may keep the names and dates to the readers who
 * hold a permission of its own, for the people they hold it for.
 */

export interface CloseItemSource {
  /** The check's key, unique among checks. */
  key: string;
  /** Translation key whose `title` and `text` describe the check. */
  messageKey: string;
  /** The permission a reader needs to see who and when; left out, every reader of the check does. */
  namesNeed?: string;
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

/** The people of these whose items the reader may see by name; null: all of them. */
async function namedFor(
  reader: ScopedSession,
  permission: string | undefined,
  personIds: readonly string[],
): Promise<ReadonlySet<string> | null> {
  if (!permission) return null;
  if (!can(reader, permission) || personIds.length === 0) return new Set();
  const rows = await reader.tx
    .select({ id: people.id })
    .from(people)
    .where(and(await personCondition(reader, permission), inArray(people.id, [...personIds])));
  return new Set(rows.map((r) => r.id));
}

async function checkOf(
  t: ScopedSession,
  state: PeriodState,
  source: CloseItemSource,
  reader: ScopedSession,
): Promise<Check> {
  const query = {
    from: state.period.fromDate,
    to: state.period.toDate,
    personIds: state.people.map((x) => x.personId),
  };
  let items: CheckItem[];
  let count: number;
  try {
    // A savepoint, so that a source that fails leaves the rest of the checks able to run.
    const found = await t.tx.transaction((tx) =>
      source.items(new ScopedSession(tx, t.actor, getFieldCipher()), query),
    );
    const open = found.filter((x) => state.personById.has(x.personId));
    count = open.length;
    const named = await namedFor(reader, source.namesNeed, query.personIds);
    items = open
      .filter((x) => !named || named.has(x.personId))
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
    count = 1;
  }
  return {
    key: source.key,
    messageKey: source.messageKey,
    blocking: true,
    count,
    items: items.slice(0, 200),
  };
}

/**
 * The checks with one more for each registered source, counted as blocking. `reader` is who the
 * names are for.
 */
export async function withCloseItems(
  t: ScopedSession,
  state: PeriodState,
  checks: CloseChecks,
  reader: ScopedSession,
): Promise<CloseChecks> {
  if (sources.size === 0) return checks;
  const added: Check[] = [];
  for (const source of sources.values()) added.push(await checkOf(t, state, source, reader));
  const blocking = checks.blocking + added.reduce((n, c) => n + c.count, 0);
  return {
    ...checks,
    checks: [...checks.checks, ...added],
    blocking,
    canPrepare: blocking === 0 && checks.status === 'ready',
  };
}
