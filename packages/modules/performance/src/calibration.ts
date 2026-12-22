import { and, asc, eq, inArray, ne, or } from '@solarhr/db/orm';
import {
  departments,
  grades,
  performanceCalibrations,
  performanceReviewInputs,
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
  type ScopedSession,
} from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { AUDIT, type CycleStatus } from './constants';
import { ownPersonOrNull, personNames, widestScope } from './context';
import { performancePermissions as p } from './permissions';
import { distribute, isRatingOf, labelOf, type Distribution, type RatingStep } from './pure';
import { loadCycle } from './cycles';

/*
 * Calibration. HR sees every review of the cycle with the manager's rating and the distribution, and
 * may change a rating with a reason; a manager sees their own line only (and counts, never names, in
 * a distribution; a line of fewer than five people shows no distribution at all). A change is a row of
 * its own and an audit entry; it is allowed only while the cycle is in calibration.
 */

export interface CalibrationRow {
  reviewId: string;
  personId: string;
  name: string;
  departmentName: string | null;
  gradeLabel: string | null;
  managerName: string | null;
  selfRating: number | null;
  managerRating: number | null;
  calibratedRating: number | null;
  /** The rating that will stand: calibrated, else the manager's. */
  rating: number | null;
  ratingLabel: string | null;
  changes: number;
  canAdjust: boolean;
}

export interface CalibrationView {
  cycle: { id: string; name: string; status: CycleStatus };
  /** The viewer sees the whole organisation's reviews in scope, not only their own line. */
  hr: boolean;
  scale: RatingStep[];
  rows: CalibrationRow[];
  distribution: Distribution;
  /** One distribution per department (HR only). */
  byDepartment: { departmentName: string; distribution: Distribution }[];
}

/** A person with HR-wide reach, not just a manager's line. */
export function isHrViewer(s: ScopedSession): boolean {
  const scope = widestScope(s.actor, p['performance.calibration.read']);
  return scope !== null && scope !== 'self' && scope !== 'team';
}

export async function calibrationView(s: ScopedSession, cycleId: string): Promise<CalibrationView> {
  if (!hasPermission(s.actor, p['performance.calibration.read'])) throw new AccessDeniedError();
  const cycle = await loadCycle(s, cycleId);
  if (cycle.status === 'draft') throw new NotFoundError('errors.performance.cycleNotFound');
  const hr = isHrViewer(s);
  const own = await ownPersonOrNull(s);
  const condition = await personCondition(s, p['performance.calibration.read']);
  const reach =
    own && !hr ? or(condition, eq(performanceReviews.managerPersonId, own.personId)) : condition;
  const rows = await s.tx
    .select({ review: performanceReviews, name: people.fullName, template: performanceTemplates })
    .from(performanceReviews)
    .innerJoin(people, eq(people.id, performanceReviews.personId))
    .innerJoin(performanceTemplates, eq(performanceTemplates.id, performanceReviews.templateId))
    .where(
      and(
        eq(performanceReviews.orgId, s.actor.orgId),
        eq(performanceReviews.cycleId, cycleId),
        eq(performanceReviews.state, 'active'),
        // Your own rating is never in your calibration table.
        own ? ne(performanceReviews.personId, own.personId) : undefined,
        reach,
      ),
    )
    .orderBy(asc(people.fullName));
  const scale = rows[0]?.template.ratingScale ?? (await defaultScale(s, cycleId));
  const ids = rows.map((r) => r.review.id);
  const changes = ids.length
    ? await s.tx
        .select({ reviewId: performanceCalibrations.reviewId })
        .from(performanceCalibrations)
        .where(inArray(performanceCalibrations.reviewId, ids))
    : [];
  const selfRatings = ids.length ? await selfRatingsOf(s, ids) : new Map<string, number | null>();
  const names = await personNames(
    s,
    rows.map((r) => r.review.managerPersonId),
  );
  const deptRows = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId));
  const gradeRows = await s.tx
    .select({ id: grades.id, label: grades.label })
    .from(grades)
    .where(eq(grades.orgId, s.actor.orgId));
  const dept = new Map(deptRows.map((d) => [d.id, d.name]));
  const grade = new Map(gradeRows.map((g) => [g.id, g.label]));
  const canAdjustPermission = hasPermission(s.actor, p['performance.calibration.adjust']);
  const view: CalibrationRow[] = rows.map(({ review, name, template }) => {
    const rating = review.calibratedRating ?? review.managerRating;
    return {
      reviewId: review.id,
      personId: review.personId,
      name,
      departmentName: review.departmentId ? (dept.get(review.departmentId) ?? null) : null,
      gradeLabel: review.gradeId ? (grade.get(review.gradeId) ?? null) : null,
      managerName: review.managerPersonId ? (names.get(review.managerPersonId) ?? null) : null,
      selfRating: selfRatings.get(review.id) ?? null,
      managerRating: review.managerRating,
      calibratedRating: review.calibratedRating,
      rating,
      ratingLabel: labelOf(template.ratingScale, rating),
      changes: changes.filter((c) => c.reviewId === review.id).length,
      canAdjust:
        canAdjustPermission && cycle.status === 'calibration' && review.managerRating !== null,
    };
  });
  const rated = view.map((r) => ({ personId: r.personId, name: r.name, rating: r.rating }));
  const scaleValues = scale.map((x) => x.value);
  const byDepartment: CalibrationView['byDepartment'] = [];
  if (hr) {
    for (const name of [...new Set(view.map((r) => r.departmentName ?? ''))].sort()) {
      const group = view.filter((r) => (r.departmentName ?? '') === name);
      byDepartment.push({
        departmentName: name,
        distribution: distribute(
          group.map((r) => ({ personId: r.personId, name: r.name, rating: r.rating })),
          scaleValues,
          { hr: true },
        ),
      });
    }
  }
  return {
    cycle: { id: cycle.id, name: cycle.name, status: cycle.status as CycleStatus },
    hr,
    scale,
    rows: view,
    distribution: distribute(rated, scaleValues, { hr }),
    byDepartment,
  };
}

async function selfRatingsOf(
  s: ScopedSession,
  reviewIds: string[],
): Promise<Map<string, number | null>> {
  const rows = await s.tx
    .select({ reviewId: performanceReviewInputs.reviewId, rating: performanceReviewInputs.rating })
    .from(performanceReviewInputs)
    .where(
      and(
        inArray(performanceReviewInputs.reviewId, reviewIds),
        eq(performanceReviewInputs.kind, 'self'),
        // A draft is its author's alone, its rating too.
        eq(performanceReviewInputs.status, 'submitted'),
      ),
    );
  return new Map(rows.map((r) => [r.reviewId, r.rating]));
}

async function defaultScale(s: ScopedSession, cycleId: string): Promise<RatingStep[]> {
  const [t] = await s.tx
    .select({ scale: performanceTemplates.ratingScale })
    .from(performanceTemplates)
    .where(
      and(eq(performanceTemplates.orgId, s.actor.orgId), eq(performanceTemplates.cycleId, cycleId)),
    )
    .limit(1);
  return t?.scale ?? [];
}

/** Changes a rating in calibration (HR), with a reason: one row of its own, one audit entry. */
export async function adjustRating(
  s: ScopedSession,
  reviewId: string,
  toRating: number,
  reason: string,
): Promise<CalibrationRow> {
  if (!hasPermission(s.actor, p['performance.calibration.adjust'])) throw new AccessDeniedError();
  const why = reason.trim();
  if (why.length < 5 || why.length > 500) throw new ValidationError('errors.performance.reason');
  const where = and(
    eq(performanceReviews.orgId, s.actor.orgId),
    eq(performanceReviews.id, reviewId),
  );
  const [found] = await s.tx
    .select({ cycleId: performanceReviews.cycleId })
    .from(performanceReviews)
    .where(where);
  if (!found) throw new NotFoundError('errors.performance.reviewNotFound');
  // The cycle first, then the review: the order release takes them in.
  const cycle = await loadCycle(s, found.cycleId, true);
  const [review] = await s.tx.select().from(performanceReviews).where(where).for('update');
  if (!review) throw new NotFoundError('errors.performance.reviewNotFound');
  const own = await ownPersonOrNull(s);
  if (own && own.personId === review.personId)
    throw new AccessDeniedError('errors.performance.ownReview');
  const condition = await personCondition(s, p['performance.calibration.adjust']);
  const [reach] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, eq(people.id, review.personId)));
  if (!reach) throw new NotFoundError('errors.performance.reviewNotFound');
  if (cycle.status !== 'calibration') throw new ConflictError('errors.performance.notCalibration');
  if (review.state !== 'active' || review.managerRating === null)
    throw new ConflictError('errors.performance.noManagerRating');
  const [template] = await s.tx
    .select({ scale: performanceTemplates.ratingScale })
    .from(performanceTemplates)
    .where(eq(performanceTemplates.id, review.templateId));
  if (!isRatingOf(template!.scale, toRating))
    throw new ValidationError('errors.performance.ratingNotInScale');
  const from = review.calibratedRating ?? review.managerRating;
  if (from === toRating) throw new ValidationError('errors.performance.noChange');
  await s.tx.insert(performanceCalibrations).values({
    orgId: s.actor.orgId,
    reviewId,
    cycleId: review.cycleId,
    subjectPersonId: review.personId,
    fromRating: from,
    toRating,
    reason: why,
    byUserId: s.actor.userId!,
  });
  await s.tx
    .update(performanceReviews)
    .set({ calibratedRating: toRating, updatedBy: s.actor.userId })
    .where(eq(performanceReviews.id, reviewId));
  await s.audit({
    action: 'performance.calibration.adjust',
    entityType: AUDIT.calibration,
    entityId: reviewId,
    before: { rating: from },
    after: { rating: toRating, reason: why },
    metadata: { cycleId: review.cycleId },
  });
  const view = await calibrationView(s, review.cycleId);
  return view.rows.find((r) => r.reviewId === reviewId)!;
}
