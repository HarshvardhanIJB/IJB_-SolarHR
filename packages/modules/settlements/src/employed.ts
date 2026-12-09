import { sql, type SQL } from '@solarhr/db/orm';

/*
 * Employed on a date, the way a seat move (WP-55) needs it. A move gives the live employment row
 * the new seat from the move date and keeps each earlier seat as a closed row naming it
 * (`continued_by_employment_id`). The live row's own `start_date` therefore says "in this seat
 * since", not "employed since": a filter on it drops a mover for any date before the move. These
 * fragments test the first day of continuous service behind the live row instead, as compensation's
 * `factsQuery` reports it. For queries over `employments` aliased `e` (the facts list's alias).
 */

/** The first day of continuous service behind the employment row aliased `e`. */
export const SERVICE_SINCE: SQL = sql.raw(
  `coalesce((select min(h.start_date) from employments h where h.continued_by_employment_id = e.id), e.start_date)`,
);

/** The employment row aliased `e` is in service on `date` (its seat periods taken together). */
export const employedOn = (date: string): SQL =>
  sql`${SERVICE_SINCE} <= ${date}::date and (e.end_date is null or e.end_date >= ${date}::date)`;
