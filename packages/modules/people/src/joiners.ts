import { sql } from '@solarhr/db/orm';
import { grantsFor, type ScopedSession } from '@solarhr/core';

/*
 * Who has joined, for everyone in the organisation. New colleagues are meant to be met by all staff,
 * so this read deliberately goes past the directory's scope, and for that reason returns four things
 * and nothing else: name, job title, department and joining date. No identifier, contact detail,
 * grade, pay or reporting line can leave through it.
 */

export interface NewJoiner {
  name: string;
  title: string | null;
  department: string | null;
  joiningDate: string;
}

/**
 * People whose joining has taken effect between `from` and `today` (both inclusive) and who are still
 * employed, for a signed-in member of staff: someone currently employed, or holding the colleague read
 * every staff role has (`people.celebrations.read`). Somebody who has left (a login whose employments
 * have all ended), and a login that is neither (an external committee member), are answered with nobody.
 */
export async function listNewJoiners(
  s: ScopedSession,
  range: { from: string; today: string },
): Promise<NewJoiner[]> {
  const orgId = s.actor.orgId;
  if (s.actor.userType !== 'staff' || !s.actor.userId || !s.actor.active) return [];
  const viewer = await s.tx.execute<{ employments: number; current: number }>(sql`
    select count(e.id)::int as employments,
           count(e.id) filter (where e.end_date is null or e.end_date >= ${range.today}::date)::int as current
      from people p
      join employments e on e.person_id = p.id and e.org_id = p.org_id
     where p.org_id = ${orgId}::uuid and p.user_id = ${s.actor.userId}::uuid`);
  const mine = viewer.rows[0];
  if (mine && mine.employments > 0 && mine.current === 0) return [];
  // A login that is nobody's current employment and holds no colleague read (an external committee
  // member, a login whose roles were all taken away) is not a colleague: it is told nobody.
  const colleague =
    (mine?.current ?? 0) > 0 || grantsFor(s.actor, 'people.celebrations.read').length > 0;
  if (!colleague) return [];

  const result = await s.tx.execute<{
    full_name: string;
    title: string | null;
    department: string | null;
    joining_date: string;
  }>(sql`
    select p.full_name, v.title, d.name as department,
           coalesce(ed.date_of_joining, e.start_date)::text as joining_date
      from people p
      join lateral (
        select * from employments x where x.person_id = p.id and x.org_id = p.org_id
         order by x.start_date desc limit 1
      ) e on true
      left join employment_details ed on ed.employment_id = e.id
      left join position_versions v
        on v.position_id = e.position_id and v.org_id = p.org_id
       and v.effective_from <= ${range.today}::date
       and (v.effective_to is null or v.effective_to >= ${range.today}::date)
      left join departments d on d.id = v.department_id
     where p.org_id = ${orgId}::uuid and p.active
       and e.start_date <= ${range.today}::date
       and coalesce(ed.date_of_joining, e.start_date) between ${range.from}::date and ${range.today}::date
       and coalesce(ed.exit_date, e.end_date, ${range.today}::date) >= ${range.today}::date
     order by joining_date, lower(p.full_name)`);
  return result.rows.map((row) => ({
    name: row.full_name,
    title: row.title,
    department: row.department,
    joiningDate: row.joining_date,
  }));
}
