import { eq } from '@solarhr/db/orm';
import { orgs } from '@solarhr/db';
import { businessDate } from '@solarhr/core';
import { cache } from 'react';
import { getDb } from '../server/db';

/**
 * The organisation's date (YYYY-MM-DD in its own time zone), computed on the server once per
 * request. Screens get it as data (see `OrgTodayProvider`): nothing derives "today" from a clock in
 * the browser, so the page the server renders and the page the browser hydrates always agree.
 */
export const loadOrgToday = cache(async (orgId: string): Promise<string> => {
  const [org] = await getDb()
    .db.select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata');
});
