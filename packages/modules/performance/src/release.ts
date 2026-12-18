import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  performanceAmendments,
  performanceCycles,
  performanceReviews,
  performanceTemplates,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  notify,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import { now as clockNow } from './clock';
import { ownPersonOrNull } from './context';
import { loadCycle } from './cycles';
import { performanceEvents } from './events';
import { performancePermissions as p } from './permissions';
import { isRatingOf } from './pure';

/*
 * Release is one audited action by HR: every active review of the cycle gets its final rating
 * (calibrated, else the manager's) and its release time in one statement, the cycle becomes
 * released, and everyone is told. After it nothing is edited: HR amends, and the amendment is a row
 * of its own (before, after, reason, who) that the person can read.
 */

export interface ReleaseSummary {
  released: number;
  excluded: number;
}

export async function releaseCycle(s: ScopedSession, cycleId: string): Promise<ReleaseSummary> {
  if (!hasPermission(s.actor, p['performance.cycle.release'])) throw new AccessDeniedError();
  const cycle = await loadCycle(s, cycleId, true);
  if (cycle.status !== 'calibration') throw new ConflictError('errors.performance.notCalibration');
  const reviews = await s.tx
    .select()
    .from(performanceReviews)
    .where(
      and(eq(performanceReviews.orgId, s.actor.orgId), eq(performanceReviews.cycleId, cycleId)),
    )
    .for('update');
  const active = reviews.filter((r) => r.state === 'active');
  if (active.length === 0) throw new ValidationError('errors.performance.emptyPopulation');
  if (active.some((r) => r.managerRating === null))
    throw new ValidationError('errors.performance.releaseIncomplete');
  const now = clockNow();
  await s.tx
    .update(performanceReviews)
    .set({
      finalRating: sql`coalesce(${performanceReviews.calibratedRating}, ${performanceReviews.managerRating})`,
      releasedAt: now,
      updatedBy: s.actor.userId,
    })
    .where(
      and(
        eq(performanceReviews.orgId, s.actor.orgId),
        eq(performanceReviews.cycleId, cycleId),
        eq(performanceReviews.state, 'active'),
      ),
    );
  await s.tx
    .update(performanceCycles)
    .set({
      status: 'released',
      releasedAt: now,
      releasedBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .where(eq(performanceCycles.id, cycleId));
  await s.audit({
    action: 'performance.cycle.release',
    entityType: AUDIT.cycle,
    entityId: cycleId,
    before: { status: 'calibration' },
    after: { status: 'released', reviews: active.length },
  });
  const logins = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(
          people.id,
          active.map((r) => r.personId),
        ),
      ),
    );
  await notify(s, {
    event: performanceEvents.released,
    recipients: logins.map((l) => l.userId).filter((u): u is string => !!u),
    vars: { cycle: cycle.name },
    link: { path: '/staff/performance/reviews/mine' },
  });
  return { released: active.length, excluded: reviews.length - active.length };
}

export type AmendField = 'rating' | 'manager_comment';

/** Amends a released review: the rating or the manager's closing comment, with a reason. The review itself is never edited. */
export async function amendReview(
  s: ScopedSession,
  reviewId: string,
  field: AmendField,
  value: string | number,
  reason: string,
): Promise<void> {
  if (!hasPermission(s.actor, p['performance.cycle.release'])) throw new AccessDeniedError();
  const why = reason.trim();
  if (why.length < 5 || why.length > 500) throw new ValidationError('errors.performance.reason');
  const [review] = await s.tx
    .select()
    .from(performanceReviews)
    .where(and(eq(performanceReviews.orgId, s.actor.orgId), eq(performanceReviews.id, reviewId)))
    .for('update');
  if (!review) throw new NotFoundError('errors.performance.reviewNotFound');
  // Nobody amends their own review, whatever they hold.
  const own = await ownPersonOrNull(s);
  if (own && own.personId === review.personId)
    throw new AccessDeniedError('errors.performance.ownReview');
  if (!review.releasedAt) throw new ConflictError('errors.performance.notReleased');
  const past = await s.tx
    .select()
    .from(performanceAmendments)
    .where(
      and(eq(performanceAmendments.reviewId, reviewId), eq(performanceAmendments.field, field)),
    )
    .orderBy(asc(performanceAmendments.createdAt));
  const last = past[past.length - 1];
  let before: unknown;
  let after: unknown;
  if (field === 'rating') {
    const [template] = await s.tx
      .select({ scale: performanceTemplates.ratingScale })
      .from(performanceTemplates)
      .where(eq(performanceTemplates.id, review.templateId));
    if (typeof value !== 'number' || !isRatingOf(template!.scale, value))
      throw new ValidationError('errors.performance.ratingNotInScale');
    before = typeof last?.after === 'number' ? last.after : review.finalRating;
    after = value;
    if (before === after) throw new ValidationError('errors.performance.noChange');
  } else {
    const text = String(value).trim();
    if (text.length < 3 || text.length > 4000)
      throw new ValidationError('errors.performance.answerLength');
    before = last?.after ?? null;
    after = text;
  }
  await s.tx.insert(performanceAmendments).values({
    orgId: s.actor.orgId,
    reviewId,
    subjectPersonId: review.personId,
    field,
    before: before as never,
    after: after as never,
    reason: why,
    byUserId: s.actor.userId!,
  });
  await s.audit({
    action: 'performance.review.amend',
    entityType: AUDIT.amendment,
    entityId: reviewId,
    before: { [field]: before as string | number | null },
    after: { [field]: after as string | number | null, reason: why },
  });
  const [cycle] = await s.tx
    .select({ name: performanceCycles.name })
    .from(performanceCycles)
    .where(eq(performanceCycles.id, review.cycleId));
  const [person] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(eq(people.id, review.personId));
  if (person?.userId)
    await notify(s, {
      event: performanceEvents.amended,
      recipients: [person.userId],
      vars: { cycle: cycle?.name ?? '' },
      link: { path: '/staff/performance/reviews/mine' },
    });
}
