import { sql } from '@solarhr/db/orm';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { performancePermissions as p } from './permissions';

export interface DueFact {
  count: number;
  dueOn: string | null;
  overdue: boolean;
}

export interface PerformanceWork {
  /** The person's own review of an open cycle waits for their self review. */
  selfReview: { cycleName: string; dueOn: string; overdue: boolean } | null;
  /** Peer feedback asked of the person. */
  peerFeedback: DueFact | null;
  /** Reviews the person writes as the manager on the cut-off date and has not submitted. */
  managerReviews: DueFact | null;
  /** Nominated peers the person, as that manager, has not decided. */
  peersToApprove: { count: number } | null;
  /** A cycle in calibration the person may adjust (HR). */
  calibration: { cycleName: string } | null;
  /** A cycle in calibration the person may release (HR). */
  release: { cycleName: string } | null;
  /** The person's released review waits for their acknowledgement. */
  acknowledge: { cycleName: string } | null;
  /** Active goals of their own whose due date has passed. */
  goalsOverdue: { count: number; oldest: string | null } | null;
}

interface Row extends Record<string, unknown> {
  self_review: { cycleName: string; dueOn: string; overdue: boolean } | null;
  peer_feedback: DueFact | null;
  manager_reviews: DueFact | null;
  peers_to_approve: number | null;
  calibrating: string | null;
  acknowledge: string | null;
  goals_overdue: { count: number; oldest: string | null } | null;
}

/**
 * What the home asks: the work waiting for this person in goals and reviews. One query (the home
 * loads many parts and keeps a budget of queries): each part is a subquery under the organisation's
 * own rows, switched off when the person lacks the permission for it. Dates are the data's (a due
 * date that passed makes a row overdue); no threshold lives here.
 */
export async function performanceWork(s: ScopedSession): Promise<PerformanceWork> {
  const org = s.actor.orgId;
  const own = hasPermission(s.actor, p['performance.review.own']);
  const peer = hasPermission(s.actor, p['performance.peer.give']);
  const team = hasPermission(s.actor, p['performance.review.team']);
  const adjust = hasPermission(s.actor, p['performance.calibration.adjust']);
  const release = hasPermission(s.actor, p['performance.cycle.release']);
  const at = clockNow().toISOString();
  const result = await s.tx.execute<Row>(sql`
    with me as (
      select id from people
       where org_id = ${org}::uuid and user_id = ${s.actor.userId}::uuid and active
    ), day as (
      select ((${at}::timestamptz) at time zone o.timezone)::date as today
        from orgs o where o.id = ${org}::uuid
    )
    select
      case when ${own}::boolean then (
        select json_build_object('cycleName', c.name, 'dueOn', c.self_due_on,
                                 'overdue', c.self_due_on < (select today from day))
          from performance_reviews r join performance_cycles c on c.id = r.cycle_id
         where r.org_id = ${org}::uuid and r.person_id in (select id from me)
           and r.state = 'active' and c.status = 'open' and r.self_submitted_at is null
         order by c.self_due_on limit 1
      ) end as self_review,
      case when ${peer}::boolean then (
        select case when count(*) = 0 then null else json_build_object(
                 'count', count(*), 'dueOn', min(c.peer_due_on),
                 'overdue', min(c.peer_due_on) < (select today from day)) end
          from performance_peer_nominations n join performance_cycles c on c.id = n.cycle_id
         where n.org_id = ${org}::uuid and n.peer_person_id in (select id from me)
           and n.status = 'approved' and c.status = 'open'
           and not exists (
             select 1 from performance_review_inputs i
              where i.review_id = n.review_id and i.kind = 'peer'
                and i.author_person_id = n.peer_person_id and i.status = 'submitted')
      ) end as peer_feedback,
      case when ${team}::boolean then (
        select case when count(*) = 0 then null else json_build_object(
                 'count', count(*), 'dueOn', min(c.manager_due_on),
                 'overdue', min(c.manager_due_on) < (select today from day)) end
          from performance_reviews r join performance_cycles c on c.id = r.cycle_id
         where r.org_id = ${org}::uuid and r.manager_person_id in (select id from me)
           and r.state = 'active' and c.status = 'open' and r.manager_submitted_at is null
      ) end as manager_reviews,
      case when ${team}::boolean then (
        select count(*)::int
          from performance_peer_nominations n
          join performance_reviews r on r.id = n.review_id
          join performance_cycles c on c.id = n.cycle_id
         where n.org_id = ${org}::uuid and r.manager_person_id in (select id from me)
           and n.status = 'nominated' and c.status = 'open'
      ) end as peers_to_approve,
      case when ${adjust || release}::boolean then (
        select c.name from performance_cycles c
         where c.org_id = ${org}::uuid and c.status = 'calibration'
         order by c.calibration_due_on limit 1
      ) end as calibrating,
      case when ${own}::boolean then (
        select c.name
          from performance_reviews r join performance_cycles c on c.id = r.cycle_id
         where r.org_id = ${org}::uuid and r.person_id in (select id from me)
           and c.status = 'released' and r.released_at is not null and r.acknowledged_at is null
         order by r.released_at limit 1
      ) end as acknowledge,
      (
        select case when count(*) = 0 then null else json_build_object(
                 'count', count(*), 'oldest', min(g.due_date)) end
          from performance_goals g
         where g.org_id = ${org}::uuid and g.owner_person_id in (select id from me)
           and g.status = 'active' and g.due_date < (select today from day)
      ) as goals_overdue
  `);
  const row = result.rows[0];
  return {
    selfReview: row?.self_review ?? null,
    peerFeedback: row?.peer_feedback ?? null,
    managerReviews: row?.manager_reviews ?? null,
    peersToApprove: row?.peers_to_approve ? { count: row.peers_to_approve } : null,
    calibration: adjust && row?.calibrating ? { cycleName: row.calibrating } : null,
    release: release && row?.calibrating ? { cycleName: row.calibrating } : null,
    acknowledge: row?.acknowledge ? { cycleName: row.acknowledge } : null,
    goalsOverdue: row?.goals_overdue ?? null,
  };
}
