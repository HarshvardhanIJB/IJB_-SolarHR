import { and, eq } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { inboxCounts, type ScopedSession } from '@solarhr/core';
import { pageNow, settle } from './context';
import { hasReports } from './team';
import { visibleEntryIds, type NavGrant } from './pure';

/** What the navigation is built from, for the signed-in person (grants plus two live facts). */
export async function navAccess(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{
  grants: NavGrant[];
  hasReports: boolean;
  hasPerson: boolean;
  approvals: number;
}> {
  const [reports, person, counts] = await Promise.all([
    settle(() => hasReports(s)),
    s.actor.userId
      ? s.tx
          .select({ id: people.id })
          .from(people)
          .where(
            and(
              eq(people.orgId, s.actor.orgId),
              eq(people.userId, s.actor.userId),
              eq(people.active, true),
            ),
          )
      : Promise.resolve([]),
    settle(() => inboxCounts(s, pageNow(options.now))),
  ]);
  return {
    grants: s.actor.grants.map((g) => ({ permission: g.permission, scopeType: g.scopeType })),
    hasReports: reports ?? false,
    hasPerson: person.length > 0,
    approvals: counts?.total ?? 0,
  };
}

/**
 * What the page needs of the navigation: the entries this person may open (decided here, so no
 * permission key reaches the browser) and the number of approvals waiting.
 */
export async function navigationFor(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ entries: string[]; approvals: number }> {
  const access = await navAccess(s, options);
  return { entries: visibleEntryIds(access), approvals: access.approvals };
}

/** The entries this person's navigation shows, flat (for tests and the phone bar). */
export async function visibleNavigation(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<string[]> {
  return visibleEntryIds(await navAccess(s, options));
}
