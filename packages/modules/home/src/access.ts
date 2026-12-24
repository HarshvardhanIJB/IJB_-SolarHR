import { and, eq } from '@solarhr/db/orm';
import { people, pettyCashFloats } from '@solarhr/db';
import { inboxCounts, type ScopedSession } from '@solarhr/core';
import { isAskedForTimesheet } from '@solarhr/module-timesheets';
import { pageNow, settle } from './context';
import { hasReports } from './team';
import { visibleEntryIds, visibleHiringLinks, visiblePaletteLinks, type NavGrant } from './pure';

/** What the navigation is built from, for the signed-in person (grants plus two live facts). */
export async function navAccess(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{
  grants: NavGrant[];
  hasReports: boolean;
  hasPerson: boolean;
  fillsTimesheet: boolean;
  isCustodian: boolean;
  approvals: number;
}> {
  const reports = await settle(() => hasReports(s));
  const person = s.actor.userId
    ? await s.tx
        .select({ id: people.id })
        .from(people)
        .where(
          and(
            eq(people.orgId, s.actor.orgId),
            eq(people.userId, s.actor.userId),
            eq(people.active, true),
          ),
        )
    : [];
  const floats = person[0]
    ? await s.tx
        .select({ id: pettyCashFloats.id })
        .from(pettyCashFloats)
        .where(
          and(
            eq(pettyCashFloats.orgId, s.actor.orgId),
            eq(pettyCashFloats.custodianPersonId, person[0].id),
            eq(pettyCashFloats.status, 'active'),
          ),
        )
        .limit(1)
    : [];
  const counts = await settle(() => inboxCounts(s, pageNow(options.now)));
  // One query (and none without the permission): this runs on every page.
  const timesheet = await settle(() =>
    isAskedForTimesheet(s, options.now ? { now: options.now } : {}),
  );
  return {
    grants: s.actor.grants.map((g) => ({ permission: g.permission, scopeType: g.scopeType })),
    hasReports: reports ?? false,
    hasPerson: person.length > 0,
    fillsTimesheet: timesheet ?? false,
    isCustodian: floats.length > 0,
    approvals: counts?.total ?? 0,
  };
}

/**
 * What the page needs of the navigation: the entries this person may open (decided here, so no
 * permission key reaches the browser), the screens of the hiring section and the extra palette
 * commands they may open, and the number of approvals waiting.
 */
export async function navigationFor(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{
  entries: string[];
  approvals: number;
  hiringLinks: string[];
  paletteLinks: string[];
}> {
  const access = await navAccess(s, options);
  return {
    entries: visibleEntryIds(access),
    approvals: access.approvals,
    hiringLinks: visibleHiringLinks(access),
    paletteLinks: visiblePaletteLinks(access),
  };
}

/** The entries this person's navigation shows, flat (for tests and the phone bar). */
export async function visibleNavigation(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<string[]> {
  return visibleEntryIds(await navAccess(s, options));
}
