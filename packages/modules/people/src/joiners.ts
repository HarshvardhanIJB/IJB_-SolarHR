import { sql, type SQL } from '@solarhr/db/orm';
import { grantsFor, type ScopedSession } from '@solarhr/core';
import { today } from './scope';

/*
 * Who has joined, for everyone in the organisation. New colleagues are meant to be met by all staff,
 * so this read deliberately goes past the directory's scope, and for that reason returns four things
 * and nothing else: name, job title, department and joining date. No identifier, contact detail,
 * grade, pay or reporting line can leave through it.
 */

/** The read every staff role holds: seeing colleagues' days (see reference.ts). */
const COLLEAGUE_READ = 'people.celebrations.read';

export interface NewJoiner {
  name: string;
  title: string | null;
  department: string | null;
  joiningDate: string;
}

/**
 * A member of the company's staff, for reads that show colleagues past the directory's scope (new
 * joiners, the people one may hand approvals to): someone with a current employment, or holding the
 * colleague read every staff role has (`people.celebrations.read`). Not an external committee member
 * or a login whose roles were all taken away.
 */
export async function isColleague(s: ScopedSession, day?: string): Promise<boolean> {
  if (grantsFor(s.actor, COLLEAGUE_READ).length > 0) return true;
  if (s.actor.userType !== 'staff' || !s.actor.userId || !s.actor.active) return false;
  const on = day ?? (await today(s.tx, s.actor.orgId));
  const result = await s.tx.execute<{ current: boolean }>(sql`
    select exists (
      select 1 from people p
        join employments e on e.person_id = p.id and e.org_id = p.org_id
       where p.org_id = ${s.actor.orgId}::uuid and p.user_id = ${s.actor.userId}::uuid
         and (e.end_date is null or e.end_date >= ${on}::date)
    ) as current`);
  return result.rows[0]?.current === true;
}

/**
 * Every grant pattern that covers the colleague read, as `permissionMatches` reads them: `*`, each
 * `prefix.*` above the key, and the key itself.
 */
const COLLEAGUE_GRANTS = [
  '*',
  ...COLLEAGUE_READ.split('.')
    .slice(0, -1)
    .map((_, index, parts) => `${parts.slice(0, index + 1).join('.')}.*`),
  COLLEAGUE_READ,
];

/**
 * The same rule as a condition in SQL, about any login: true when `userId` (a column of the query it
 * is put in, or a value) is a colleague on `day`. An active staff login with a current employment,
 * or one holding, in a role assignment in force that day, a grant that covers the colleague read:
 * what `loadActor` and `grantsFor` give that login's own session. The approval engine puts it in
 * its own queries about the two people of a delegation, when one is made and each time one is used
 * (registered in `registerPeopleModule`), so approvals are handed over between colleagues only.
 * Its aliases all start with `c`, so it can sit in a query that names `users` or `u`.
 */
export function colleagueCondition(input: { orgId: string; userId: SQL; onDate: string }): SQL {
  const { orgId, userId, onDate } = input;
  const grants = sql.join(
    COLLEAGUE_GRANTS.map((grant) => sql`${grant}`),
    sql`, `,
  );
  return sql`exists (
    select 1 from users cu
     where cu.id = ${userId} and cu.org_id = ${orgId}::uuid
       and cu.status = 'active' and cu.user_type = 'staff'
       and (exists (
              select 1 from people cp
                join employments ce on ce.person_id = cp.id and ce.org_id = cp.org_id
               where cp.org_id = cu.org_id and cp.user_id = cu.id
                 and (ce.end_date is null or ce.end_date >= ${onDate}::date))
         or exists (
              select 1 from role_assignments cra
                join roles cr on cr.id = cra.role_id and cr.org_id = cra.org_id
                join role_permissions crp on crp.role_id = cr.id
               where cra.org_id = cu.org_id and cra.user_id = cu.id
                 and cra.effective_from <= ${onDate}::date
                 and (cra.effective_to is null or cra.effective_to >= ${onDate}::date)
                 and crp.permission in (${grants}))))`;
}

/** Which of `userIds` are colleagues on `day` (`colleagueCondition`), in one query. */
export async function colleaguesAmong(
  s: ScopedSession,
  userIds: readonly string[],
  day: string,
): Promise<Set<string>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Set();
  const orgId = s.actor.orgId;
  const wanted = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const result = await s.tx.execute<{ id: string }>(sql`
    select u.id from users u
     where u.org_id = ${orgId}::uuid and u.id in (${wanted})
       and ${colleagueCondition({ orgId, userId: sql`u.id`, onDate: day })}`);
  return new Set(result.rows.map((row) => row.id));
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
  if (!(await isColleague(s, range.today))) return [];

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
