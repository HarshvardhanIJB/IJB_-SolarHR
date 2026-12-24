import { sql } from '@solarhr/db/orm';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import { orgToday, peopleInScope, holdsWide, lineOfActor, ownPersonOrNull } from './context';
import { learningPermissions as p } from './permissions';

export interface LearningWork {
  /** The person's own open training that is due soon or overdue. */
  myTraining: { count: number; overdue: number; firstDue: string } | null;
  /** The person's own certificates that have expired or will within the reminder window. */
  myCertificates: { count: number; expired: number; firstExpiry: string } | null;
  /** Proposed skills and certificates waiting for this person's confirmation. */
  toConfirm: { count: number } | null;
  /** Overdue training of the people in the person's reporting line. */
  teamOverdue: { count: number; oldest: string } | null;
}

interface Row extends Record<string, unknown> {
  my_training: LearningWork['myTraining'];
  my_certificates: LearningWork['myCertificates'];
  to_confirm: number | null;
  team_overdue: LearningWork['teamOverdue'];
}

const uuids = (ids: readonly string[]) =>
  ids.length === 0
    ? sql`array[]::uuid[]`
    : sql`array[${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]`;

/**
 * What the home asks. The person lists are read first only for those who have any; the facts
 * themselves come in one query (the home keeps a budget of queries).
 */
export async function learningWork(s: ScopedSession): Promise<LearningWork> {
  const empty: LearningWork = {
    myTraining: null,
    myCertificates: null,
    toConfirm: null,
    teamOverdue: null,
  };
  if (!hasPermission(s.actor, p['learning.self.use'])) return empty;
  const org = s.actor.orgId;
  const today = await orgToday(s);
  const own = await ownPersonOrNull(s);
  const confirms = holdsWide(s, p['learning.record.confirm'])
    ? [...(await peopleInScope(s, p['learning.record.confirm'])).keys()].filter(
        (id) => id !== own?.personId,
      )
    : [];
  const line = holdsWide(s, p['learning.record.read']) ? [...(await lineOfActor(s))] : [];
  const me = own?.personId ?? '00000000-0000-0000-0000-000000000000';
  const user = s.actor.userId ?? '00000000-0000-0000-0000-000000000000';
  const result = await s.tx.execute<Row>(sql`
    with settings as (
      select due_soon_days as soon,
             coalesce((select max(v::int) from jsonb_array_elements_text(cert_reminder_days) v), 0) as warn
        from learning_settings where org_id = ${org}::uuid
    )
    select
      (
        select case when count(*) = 0 then null else json_build_object(
                 'count', count(*), 'overdue', count(*) filter (where a.due_on < ${today}::date),
                 'firstDue', min(a.due_on)) end
          from learning_assignments a, settings
         where a.org_id = ${org}::uuid and a.person_id = ${me}::uuid
           and a.completed_on is null and a.cancelled_on is null
           and a.due_on <= ${today}::date + settings.soon
      ) as my_training,
      (
        select case when count(*) = 0 then null else json_build_object(
                 'count', count(*), 'expired', count(*) filter (where c.expires_on < ${today}::date),
                 'firstExpiry', min(c.expires_on)) end
          from learning_person_certifications c, settings
         where c.org_id = ${org}::uuid and c.person_id = ${me}::uuid and c.status = 'confirmed'
           and c.expires_on <= ${today}::date + settings.warn
      ) as my_certificates,
      (
        select count(*)::int from (
          select person_id, proposed_by from learning_person_skills
           where org_id = ${org}::uuid and status = 'proposed'
          union all
          select person_id, proposed_by from learning_person_certifications
           where org_id = ${org}::uuid and status = 'proposed'
        ) w
        where w.person_id = any(${uuids(confirms)}) and w.proposed_by <> ${user}::uuid
      ) as to_confirm,
      (
        select case when count(*) = 0 then null else json_build_object(
                 'count', count(*), 'oldest', min(a.due_on)) end
          from learning_assignments a
         where a.org_id = ${org}::uuid and a.person_id = any(${uuids(line)})
           and a.completed_on is null and a.cancelled_on is null and a.due_on < ${today}::date
      ) as team_overdue
  `);
  const row = result.rows[0];
  return {
    myTraining: row?.my_training ?? null,
    myCertificates: row?.my_certificates ?? null,
    toConfirm: row?.to_confirm ? { count: row.to_confirm } : null,
    teamOverdue: row?.team_overdue ?? null,
  };
}
