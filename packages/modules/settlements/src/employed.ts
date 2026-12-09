import { sql, type SQL } from '@solarhr/db/orm';
import type { AnyPgColumn } from '@solarhr/db/pg-core';

/*
 * Employed on a date, the way a seat move (WP-55) needs it. A move gives the live employment row
 * the new seat from the move date and keeps each earlier seat as a closed row naming it
 * (`continued_by_employment_id`). The live row's own `start_date` therefore says "in this seat
 * since", not "employed since": a filter on it drops a mover for any date before the move. These
 * fragments test the first day of continuous service behind the live row instead, as compensation's
 * `factsQuery` and org's `continuousServiceStarts` report it. One definition, for raw queries over
 * `employments e` (the facts list's alias) and for Drizzle queries over the table.
 */

type Ref = AnyPgColumn | SQL;

/** The first day of continuous service behind an employment row: its earliest seat's start. */
export function serviceSince(row: { id: Ref; startDate: Ref; orgId: Ref }): SQL {
  return sql`coalesce((select min(h.start_date) from employments h
                        where h.org_id = ${row.orgId}
                          and h.continued_by_employment_id = ${row.id}), ${row.startDate})`;
}

/** The same, for the employment row aliased `e` in a raw query. */
export const SERVICE_SINCE: SQL = serviceSince({
  id: sql.raw('e.id'),
  startDate: sql.raw('e.start_date'),
  orgId: sql.raw('e.org_id'),
});

/** The employment row aliased `e` is in service on `date` (its seat periods taken together). */
export const employedOn = (date: string): SQL =>
  sql`${SERVICE_SINCE} <= ${date}::date and (e.end_date is null or e.end_date >= ${date}::date)`;
