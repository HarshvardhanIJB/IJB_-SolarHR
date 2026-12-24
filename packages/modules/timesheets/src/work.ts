import { and, eq, sql } from '@solarhr/db/orm';
import { people, timesheetWeeks } from '@solarhr/db';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { loadDays, orgSettings, today as orgToday } from './context';
import { timesheetPermissions as p } from './permissions';
import { addDays, availableMinutes, datesIn, isClosedWeek, weekRange } from './pure';
import { lockedDates } from './weeks';

/*
 * The signed-in person's own timesheet, for the navigation and the home. The navigation is built on
 * every page, so its question is one query. The home asks for the week still to be sent in a request
 * of its own, so the home's own reads stay as they were; its queries concern one person and do not
 * grow with the number of rows.
 */

/** A person the setting no longer asks still reaches their weeks of this many days back. */
const RECENT_DAYS = 62;

/** Show the entry: the setting asks this person today, or they have recent weeks. One query. */
export async function isAskedForTimesheet(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<boolean> {
  if (!s.actor.userId || !hasPermission(s.actor, p['timesheets.week.submit'])) return false;
  const at = (options.now ?? clockNow()).toISOString();
  const result = await s.tx.execute<{ asked: boolean }>(sql`
    select exists (
      select 1
        from people p
        join orgs o on o.id = p.org_id
       cross join lateral (select (${at}::timestamptz at time zone o.timezone)::date as today) d
       where p.org_id = ${s.actor.orgId}::uuid and p.user_id = ${s.actor.userId}::uuid and p.active
         and (
           exists (select 1 from timesheet_weeks w
                    where w.org_id = p.org_id and w.person_id = p.id
                      and w.week_start >= d.today - ${RECENT_DAYS}::int)
           or exists (
             select 1
               from employments e
               join position_versions v
                 on v.org_id = e.org_id and v.position_id = e.position_id
                and v.effective_from <= d.today
                and (v.effective_to is null or v.effective_to >= d.today)
               join timesheet_fillers f
                 on f.org_id = e.org_id
                and ((f.kind = 'department' and f.target_id = v.department_id)
                  or (f.kind = 'grade' and f.target_id = v.grade_id)
                  or (f.kind = 'position' and f.target_id = v.position_id))
              where e.org_id = p.org_id and e.person_id = p.id
                and e.start_date <= d.today and (e.end_date is null or e.end_date >= d.today))
         )
    ) as asked`);
  return result.rows[0]?.asked === true;
}

/**
 * The first day of the last finished week if the person was asked for it and has not sent it. A week
 * sent back has a row of its own on the home (the approval inbox's), and a closed one cannot be sent.
 */
export async function dueTimesheetWeek(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ dueWeek: string | null }> {
  const nothing = { dueWeek: null };
  if (!(await isAskedForTimesheet(s, options))) return nothing;
  const [person] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId!)));
  if (!person) return nothing;
  const today = await orgToday(s, options.now ?? clockNow());
  const settings = await orgSettings(s);
  const current = weekRange(today, settings.weekStartDay);
  const last = weekRange(addDays(current.from, -1), settings.weekStartDay);
  if (today <= addDays(last.to, settings.remindAfterDays)) return nothing;
  const [week] = await s.tx
    .select({ status: timesheetWeeks.status, approvedVersion: timesheetWeeks.approvedVersion })
    .from(timesheetWeeks)
    .where(
      and(
        eq(timesheetWeeks.orgId, s.actor.orgId),
        eq(timesheetWeeks.personId, person.id),
        eq(timesheetWeeks.weekStart, last.from),
      ),
    );
  // An approved week has been sent, whatever a correction of it is doing.
  if (week && (week.approvedVersion !== null || ['submitted', 'sent_back'].includes(week.status))) {
    return nothing;
  }
  const days = (await loadDays(s, [person.id], last)).get(person.id) ?? [];
  if (!days.some((d) => d.asked && availableMinutes(d) > 0)) return nothing;
  const dates = datesIn(last);
  if (isClosedWeek(dates, await lockedDates(s, person.id, dates))) return nothing;
  return { dueWeek: last.from };
}
