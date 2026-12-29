import type { ScopedSession } from '@solarhr/core';
import { isPeriodLocked } from './seams';

/*
 * The closed days of many people at once, for an import (WP-63a). Period close registers its own
 * batched lookup, which also holds the periods until the transaction ends; without it each day is
 * asked through the ordinary period lock.
 */

export type ClosedDaysProvider = (
  s: ScopedSession,
  query: { personIds: readonly string[]; from: string; to: string },
) => Promise<ReadonlyMap<string, ReadonlySet<string>>>;

let provider: ClosedDaysProvider | null = null;

export function registerClosedDaysProvider(next: ClosedDaysProvider | null): void {
  provider = next;
}

export const hasClosedDaysProvider = () => provider !== null;

export const dayKey = (personId: string, date: string) => `${personId}|${date}`;

/** Which of these person-days are in a closed period. */
export async function closedDays(
  s: ScopedSession,
  days: readonly { personId: string; date: string }[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (days.length === 0) return out;
  const dates = days.map((d) => d.date).sort();
  if (provider) {
    const closed = await provider(s, {
      personIds: [...new Set(days.map((d) => d.personId))],
      from: dates[0]!,
      to: dates.at(-1)!,
    });
    for (const d of days)
      if (closed.get(d.personId)?.has(d.date)) out.add(dayKey(d.personId, d.date));
    return out;
  }
  const seen = new Set<string>();
  for (const d of days) {
    const key = dayKey(d.personId, d.date);
    if (seen.has(key)) continue;
    seen.add(key);
    if (await isPeriodLocked(s, d)) out.add(key);
  }
  return out;
}
