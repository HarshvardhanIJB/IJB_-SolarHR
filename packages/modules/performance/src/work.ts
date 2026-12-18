import { and, asc, eq, lt } from '@solarhr/db/orm';
import { performanceCycles, performanceGoals, performanceReviews } from '@solarhr/db';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import { orgToday, ownPersonOrNull } from './context';
import { performancePermissions as p } from './permissions';
import { peerRequests, teamReviews } from './reviews';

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
  /** Reviews of people in their line waiting for the manager's review. */
  managerReviews: DueFact | null;
  /** Nominated peers the manager has not decided. */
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

/**
 * What the home asks: the work waiting for this person in goals and reviews, from the module's own
 * reads under the person's own permissions. Dates are the data's (a due date that passed makes a
 * row overdue); no threshold lives here.
 */
export async function performanceWork(s: ScopedSession): Promise<PerformanceWork> {
  const out: PerformanceWork = {
    selfReview: null,
    peerFeedback: null,
    managerReviews: null,
    peersToApprove: null,
    calibration: null,
    release: null,
    acknowledge: null,
    goalsOverdue: null,
  };
  const today = await orgToday(s);
  const own = await ownPersonOrNull(s);

  if (own && hasPermission(s.actor, p['performance.review.own'])) {
    const mine = await s.tx
      .select({ review: performanceReviews, cycle: performanceCycles })
      .from(performanceReviews)
      .innerJoin(performanceCycles, eq(performanceCycles.id, performanceReviews.cycleId))
      .where(
        and(
          eq(performanceReviews.orgId, s.actor.orgId),
          eq(performanceReviews.personId, own.personId),
          eq(performanceReviews.state, 'active'),
        ),
      )
      .orderBy(asc(performanceCycles.selfDueOn));
    for (const { review, cycle } of mine) {
      if (cycle.status === 'open' && review.selfSubmittedAt === null && !out.selfReview) {
        out.selfReview = {
          cycleName: cycle.name,
          dueOn: cycle.selfDueOn,
          overdue: cycle.selfDueOn < today,
        };
      }
      if (
        cycle.status === 'released' &&
        review.releasedAt &&
        review.acknowledgedAt === null &&
        !out.acknowledge
      ) {
        out.acknowledge = { cycleName: cycle.name };
      }
    }
  }

  if (own && hasPermission(s.actor, p['performance.peer.give'])) {
    const asked = (await peerRequests(s)).filter((r) => r.status !== 'submitted');
    if (asked.length > 0) {
      const dueOn = asked.map((r) => r.dueOn).sort()[0] ?? null;
      out.peerFeedback = { count: asked.length, dueOn, overdue: dueOn !== null && dueOn < today };
    }
  }

  if (hasPermission(s.actor, p['performance.review.team'])) {
    const team = await teamReviews(s);
    if (team.cycle && team.cycle.status === 'open') {
      const waiting = team.rows.filter(
        (r) => r.state === 'active' && !r.managerSubmitted && r.mine,
      );
      if (waiting.length > 0)
        out.managerReviews = {
          count: waiting.length,
          dueOn: team.cycle.managerDueOn,
          overdue: team.cycle.managerDueOn < today,
        };
      const pending = team.rows.reduce((sum, r) => sum + (r.mine ? r.peersPending : 0), 0);
      if (pending > 0) out.peersToApprove = { count: pending };
    }
  }

  const adjust = hasPermission(s.actor, p['performance.calibration.adjust']);
  const release = hasPermission(s.actor, p['performance.cycle.release']);
  if (adjust || release) {
    const [calibrating] = await s.tx
      .select({ name: performanceCycles.name })
      .from(performanceCycles)
      .where(
        and(
          eq(performanceCycles.orgId, s.actor.orgId),
          eq(performanceCycles.status, 'calibration'),
        ),
      )
      .orderBy(asc(performanceCycles.calibrationDueOn))
      .limit(1);
    if (calibrating) {
      if (adjust) out.calibration = { cycleName: calibrating.name };
      if (release) out.release = { cycleName: calibrating.name };
    }
  }

  if (own) {
    const late = await s.tx
      .select({ dueDate: performanceGoals.dueDate })
      .from(performanceGoals)
      .where(
        and(
          eq(performanceGoals.orgId, s.actor.orgId),
          eq(performanceGoals.ownerPersonId, own.personId),
          eq(performanceGoals.status, 'active'),
          lt(performanceGoals.dueDate, today),
        ),
      )
      .orderBy(asc(performanceGoals.dueDate));
    if (late.length > 0) out.goalsOverdue = { count: late.length, oldest: late[0]!.dueDate };
  }
  return out;
}
