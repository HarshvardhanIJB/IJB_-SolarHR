/*
 * Which period a screen opens on. Pure: the list and the viewer's own legal entities come in.
 */

export interface ChoosablePeriod {
  id: string;
  legalEntityId: string;
  from: string;
  to: string;
  status: string;
  ended: boolean;
}

/**
 * The period a screen opens on when none was chosen: the newest period that has ended and is not closed.
 * When two legal entities have a period of the same dates, the viewer's own come first: `preferredEntityIds`
 * lists the legal entities their people work in, the one with most people first, and only periods of
 * those are considered while any of them has one to offer. Otherwise: the newest period that ended, then
 * the first in the list. Never decided by an id.
 */
export function chooseDefaultPeriod<T extends ChoosablePeriod>(
  periods: readonly T[],
  preferredEntityIds: readonly string[] = [],
): T | undefined {
  const rank = (p: T) => {
    const i = preferredEntityIds.indexOf(p.legalEntityId);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const newestFirst = (list: readonly T[]) =>
    [...list].sort((a, b) => b.from.localeCompare(a.from) || rank(a) - rank(b));
  const mine =
    preferredEntityIds.length > 0 ? periods.filter((p) => rank(p) !== Number.MAX_SAFE_INTEGER) : [];
  for (const pool of mine.length > 0 ? [mine, periods] : [periods]) {
    const open = newestFirst(pool.filter((p) => p.ended && p.status !== 'closed'))[0];
    if (open) return open;
    const ended = newestFirst(pool.filter((p) => p.ended))[0];
    if (ended) return ended;
  }
  return newestFirst(periods)[0];
}

/**
 * Whether a screen must say whose period it shows: more than one company is listed, or the one shown
 * is not one the viewer's people work in.
 */
export function namesCompany(
  periods: readonly ChoosablePeriod[],
  shown: ChoosablePeriod,
  preferredEntityIds: readonly string[] = [],
): boolean {
  if (new Set(periods.map((p) => p.legalEntityId)).size > 1) return true;
  return preferredEntityIds.length > 0 && !preferredEntityIds.includes(shown.legalEntityId);
}
