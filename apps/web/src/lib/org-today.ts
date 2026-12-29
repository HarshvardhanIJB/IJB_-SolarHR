import { eq } from '@solarhr/db/orm';
import { orgs } from '@solarhr/db';
import { businessDate } from '@solarhr/core';
import { cache } from 'react';
import { getDb } from '../server/db';

/** The organisation's own row as the layouts need it, read once per request. */
const loadOrg = cache(async (orgId: string) => {
  const [org] = await getDb()
    .db.select({ name: orgs.name, timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, orgId));
  return org;
});

/** The organisation's own name, for the header of the pages its candidates see. */
export const loadOrgName = async (orgId: string): Promise<string | undefined> =>
  (await loadOrg(orgId))?.name;

/**
 * The organisation's date (YYYY-MM-DD in its own time zone), computed on the server once per
 * request. Screens get it as data (see `OrgTodayProvider`): nothing derives "today" from a clock in
 * the browser, so the page the server renders and the page the browser hydrates always agree.
 */
export const loadOrgToday = cache(async (orgId: string): Promise<string> => {
  const org = await loadOrg(orgId);
  return businessDate(org?.timezone ?? 'Asia/Kolkata');
});
