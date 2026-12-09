import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import {
  departments,
  employmentDetails,
  employments,
  joiningLetters,
  people,
  probationPeriods,
  probationReviews,
  type Database,
} from '@solarhr/db';
import {
  ConflictError,
  defineApprovalEntity,
  hasPermission,
  NotFoundError,
  submitForApproval,
  systemActor,
  ValidationError,
  withdrawRequest,
  withScope,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import {
  generateDocument,
  getPublishedVersion,
  parseFields,
  type MergeData,
  type PdfRenderer,
} from '@solarhr/core/templates';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { positionsAsOf } from '@solarhr/module-org';
import { registerTimelineSource, updateEmploymentDetails } from '@solarhr/module-people';
import { usersWithPermission } from '@solarhr/module-recruitment';
import { z } from 'zod';
import {
  delegated,
  orgToday,
  probationPeriodsResource,
  requirePermission,
  requireStaff,
  sessionToday,
  trustedSession,
  userNames,
} from './context';
import { checkExtension, daysBetween, probationState, type ProbationState } from './logic';
import { managerForSeat, personNames, seatOfPerson } from './lookup';
import { joiningEvents, notifyQuietly, STAFF_LINKS } from './notify';
import {
  AUDIT,
  DOCUMENT_TYPES,
  PERSON_OWNER_TYPE,
  PROBATION_APPROVAL,
  TEMPLATES,
  joiningPermissions as p,
} from './permissions';
import { loadSettings } from './settings';
import { SIGNING_GRANTS } from './joiner';

/*
 * Probation (ONB-12). The end of probation is a list of dated rows (the first from conversion, one
 * more for every extension). A manager records a review and a recommendation; HR decides through the
 * approval engine, and the person who recorded it can never decide it. Confirming sets the
 * confirmation date and issues a letter; extending adds a row (within the limit of the settings) and
 * issues a letter; not confirming records it and calls the hooks a later offboarding package
 * registers: nothing here ends an employment.
 */

export type PeriodRow = typeof probationPeriods.$inferSelect;
export type ReviewRow = typeof probationReviews.$inferSelect;
export type LetterRow = typeof joiningLetters.$inferSelect;

export const REVIEW_REASON = { min: 5, max: 600 } as const;

// --------------------------------------------------------------------------- outcome hooks

export interface ProbationOutcome {
  reviewId: string;
  employmentId: string;
  personId: string;
  /** Only `not_confirmed` calls the hooks: confirming and extending are handled here. */
  outcome: 'not_confirmed';
  decidedBy: string | null;
  decidedOn: string;
}
export type ProbationOutcomeHook = (s: ScopedSession, event: ProbationOutcome) => Promise<void>;
const outcomeHooks: ProbationOutcomeHook[] = [];

/**
 * Registers a function to run, in the decision's transaction, when HR decides not to confirm. A later
 * offboarding package registers here; nothing in this package ends the employment.
 */
export function registerProbationOutcomeHook(hook: ProbationOutcomeHook): void {
  if (!outcomeHooks.includes(hook)) outcomeHooks.push(hook);
}

// ----------------------------------------------------------------------------------- reading

async function currentPeriods(
  s: ScopedSession,
  extra?: ReturnType<typeof eq>,
): Promise<Map<string, { current: PeriodRow; first: PeriodRow; extensions: number }>> {
  const scope = await s.where(probationPeriodsResource, p['joining.probation.read']);
  const rows = await s.tx
    .select()
    .from(probationPeriods)
    .where(extra ? and(scope, extra) : scope)
    .orderBy(asc(probationPeriods.createdAt));
  const out = new Map<string, { current: PeriodRow; first: PeriodRow; extensions: number }>();
  for (const row of rows) {
    const seen = out.get(row.employmentId);
    out.set(row.employmentId, {
      first: seen?.first ?? row,
      current: row,
      extensions: (seen?.extensions ?? 0) + (row.source === 'extension' ? 1 : 0),
    });
  }
  return out;
}

export interface TrackerItem {
  employmentId: string;
  personId: string;
  name: string;
  positionTitle: string;
  employeeCode: string | null;
  startDate: string;
  endDate: string;
  daysLeft: number;
  state: ProbationState;
  extensions: number;
  confirmationDate: string | null;
  review: {
    id: string;
    recommendation: ReviewRow['recommendation'];
    extendMonths: number | null;
    recordedByName: string | null;
    recordedAt: string;
  } | null;
}

export interface TrackerFilter {
  states?: ProbationState[] | undefined;
  search?: string | undefined;
}

const DEFAULT_STATES: ProbationState[] = ['ending_soon', 'due', 'overdue'];

/**
 * Probations of the people in scope: for HR everyone, for a manager their own line. By default the
 * ones that are ending soon, due or overdue; pass `states` to see the others.
 */
export async function probationTracker(
  s: ScopedSession,
  filter: TrackerFilter = {},
): Promise<{
  today: string;
  dueSoonDays: number;
  items: TrackerItem[];
  counts: Record<ProbationState, number>;
}> {
  requireStaff(s);
  requirePermission(s, p['joining.probation.read']);
  const today = await sessionToday(s);
  const settings = await loadSettings(s.tx, s.actor.orgId);
  const periods = await currentPeriods(s);
  const employmentIds = [...periods.keys()];
  const counts: Record<ProbationState, number> = {
    on_track: 0,
    ending_soon: 0,
    due: 0,
    overdue: 0,
    confirmed: 0,
    not_confirmed: 0,
  };
  if (employmentIds.length === 0)
    return { today, dueSoonDays: settings.probationDueSoonDays, items: [], counts };
  const t = trustedSession(s);
  const details = await t.tx
    .select()
    .from(employmentDetails)
    .where(inArray(employmentDetails.employmentId, employmentIds));
  const jobs = await t.tx
    .select({ id: employments.id, positionId: employments.positionId })
    .from(employments)
    .where(inArray(employments.id, employmentIds));
  const seats = new Map(
    (await positionsAsOf(t, { asOf: today })).map((seat) => [seat.positionId, seat]),
  );
  const reviews = await s.tx
    .select()
    .from(probationReviews)
    .where(
      and(
        inArray(probationReviews.employmentId, employmentIds),
        eq(probationReviews.status, 'awaiting_decision'),
      ),
    );
  const names = await personNames(
    t.tx,
    s.actor.orgId,
    [...periods.values()].map((x) => x.current.personId),
  );
  const reviewers = await userNames(
    t.tx,
    reviews.map((r) => r.recordedBy),
  );
  const notConfirmed = new Set(
    (
      await t.tx
        .select({ employmentId: probationReviews.employmentId })
        .from(probationReviews)
        .where(
          and(
            inArray(probationReviews.employmentId, employmentIds),
            eq(probationReviews.recommendation, 'do_not_confirm'),
            eq(probationReviews.status, 'applied'),
          ),
        )
    ).map((r) => r.employmentId),
  );
  let items: TrackerItem[] = [];
  for (const [employmentId, { current, first, extensions }] of periods) {
    const detail = details.find((d) => d.employmentId === employmentId);
    const seat = seats.get(jobs.find((j) => j.id === employmentId)?.positionId ?? '');
    const confirmed = detail?.confirmationDate != null;
    const state = probationState({
      endDate: current.endDate,
      today,
      dueSoonDays: settings.probationDueSoonDays,
      confirmed,
      notConfirmed: notConfirmed.has(employmentId),
    });
    counts[state] += 1;
    const review = reviews.find((r) => r.employmentId === employmentId);
    items.push({
      employmentId,
      personId: current.personId,
      name: names.get(current.personId)?.name ?? '',
      positionTitle: seat?.title ?? '',
      employeeCode: detail?.employeeCode ?? null,
      startDate: first.startDate,
      endDate: current.endDate,
      daysLeft: daysBetween(today, current.endDate),
      state,
      extensions,
      confirmationDate: detail?.confirmationDate ?? null,
      review: review
        ? {
            id: review.id,
            recommendation: review.recommendation as ReviewRow['recommendation'],
            extendMonths: review.extendMonths,
            recordedByName: review.recordedBy ? (reviewers.get(review.recordedBy) ?? null) : null,
            recordedAt: review.createdAt.toISOString(),
          }
        : null,
    });
  }
  const wanted = filter.states ?? DEFAULT_STATES;
  items = items.filter((i) => wanted.includes(i.state));
  const q = filter.search?.trim().toLowerCase();
  if (q)
    items = items.filter((i) =>
      `${i.name} ${i.positionTitle} ${i.employeeCode ?? ''}`.toLowerCase().includes(q),
    );
  items.sort((a, b) => a.endDate.localeCompare(b.endDate) || a.name.localeCompare(b.name));
  return { today, dueSoonDays: settings.probationDueSoonDays, items, counts };
}

export interface ProbationRecord {
  today: string;
  employmentId: string;
  personId: string;
  name: string;
  positionTitle: string;
  state: ProbationState;
  startDate: string;
  endDate: string;
  daysLeft: number;
  confirmationDate: string | null;
  maxTotalMonths: number;
  periods: {
    id: string;
    endDate: string;
    effectiveFrom: string;
    source: 'conversion' | 'extension';
    monthsAdded: number | null;
  }[];
  reviews: {
    id: string;
    recommendation: ReviewRow['recommendation'];
    extendMonths: number | null;
    reason: string;
    status: ReviewRow['status'];
    recordedByName: string | null;
    recordedAt: string;
    decidedByName: string | null;
    decidedAt: string | null;
    approvalRequestId: string | null;
    recordedByViewer: boolean;
  }[];
  letters: { id: string; kind: LetterRow['kind']; status: LetterRow['status']; issuedAt: string }[];
  canReview: boolean;
  canDecide: boolean;
}

/** One probation with its dated rows, reviews and letters. Needs `joining.probation.read` for the person. */
export async function getProbationRecord(
  s: ScopedSession,
  employmentId: string,
): Promise<ProbationRecord> {
  requireStaff(s);
  requirePermission(s, p['joining.probation.read']);
  const periods = await currentPeriods(s, eq(probationPeriods.employmentId, employmentId));
  const entry = periods.get(employmentId);
  if (!entry) throw new NotFoundError();
  const today = await sessionToday(s);
  const settings = await loadSettings(s.tx, s.actor.orgId);
  const t = trustedSession(s);
  const all = await t.tx
    .select()
    .from(probationPeriods)
    .where(eq(probationPeriods.employmentId, employmentId))
    .orderBy(asc(probationPeriods.createdAt));
  const reviews = await t.tx
    .select()
    .from(probationReviews)
    .where(eq(probationReviews.employmentId, employmentId))
    .orderBy(desc(probationReviews.createdAt));
  const letters = await t.tx
    .select()
    .from(joiningLetters)
    .where(eq(joiningLetters.employmentId, employmentId))
    .orderBy(desc(joiningLetters.createdAt));
  const names = await userNames(
    t.tx,
    reviews.flatMap((r) => [r.recordedBy, r.decidedBy]),
  );
  const [detail] = await t.tx
    .select()
    .from(employmentDetails)
    .where(eq(employmentDetails.employmentId, employmentId));
  const [job] = await t.tx
    .select({ positionId: employments.positionId })
    .from(employments)
    .where(eq(employments.id, employmentId));
  const seat = job
    ? (await positionsAsOf(t, { asOf: today })).find((x) => x.positionId === job.positionId)
    : undefined;
  const person = (await personNames(t.tx, s.actor.orgId, [entry.current.personId])).get(
    entry.current.personId,
  );
  const open = reviews.find((r) => r.status === 'awaiting_decision');
  const confirmed = detail?.confirmationDate != null;
  const notConfirmed = reviews.some(
    (r) => r.recommendation === 'do_not_confirm' && r.status === 'applied',
  );
  return {
    today,
    employmentId,
    personId: entry.current.personId,
    name: person?.name ?? '',
    positionTitle: seat?.title ?? '',
    state: probationState({
      endDate: entry.current.endDate,
      today,
      dueSoonDays: settings.probationDueSoonDays,
      confirmed,
      notConfirmed,
    }),
    startDate: entry.first.startDate,
    endDate: entry.current.endDate,
    daysLeft: daysBetween(today, entry.current.endDate),
    confirmationDate: detail?.confirmationDate ?? null,
    maxTotalMonths: settings.probationMaxTotalMonths,
    periods: all.map((x) => ({
      id: x.id,
      endDate: x.endDate,
      effectiveFrom: x.effectiveFrom,
      source: x.source as 'conversion' | 'extension',
      monthsAdded: x.monthsAdded,
    })),
    reviews: reviews.map((r) => ({
      id: r.id,
      recommendation: r.recommendation as ReviewRow['recommendation'],
      extendMonths: r.extendMonths,
      reason: r.reason,
      status: r.status as ReviewRow['status'],
      recordedByName: r.recordedBy ? (names.get(r.recordedBy) ?? null) : null,
      recordedAt: r.createdAt.toISOString(),
      decidedByName: r.decidedBy ? (names.get(r.decidedBy) ?? null) : null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      approvalRequestId: r.approvalRequestId,
      recordedByViewer: r.recordedBy === s.actor.userId,
    })),
    letters: letters.map((l) => ({
      id: l.id,
      kind: l.kind as LetterRow['kind'],
      status: l.status as LetterRow['status'],
      issuedAt: l.createdAt.toISOString(),
    })),
    canReview:
      hasPermission(s.actor, p['joining.probation.review']) && !confirmed && !notConfirmed && !open,
    canDecide:
      hasPermission(s.actor, p['joining.probation.decide']) &&
      Boolean(open) &&
      open?.recordedBy !== s.actor.userId,
  };
}

// ------------------------------------------------------------------------- recording a review

export const reviewInput = z
  .strictObject({
    recommendation: z.enum(['confirm', 'extend', 'do_not_confirm']),
    extendMonths: z.number().int().min(1).max(60).nullish(),
    reason: z.string().trim().min(REVIEW_REASON.min).max(REVIEW_REASON.max),
  })
  .refine((v) => (v.recommendation === 'extend') === (v.extendMonths != null), {
    path: ['extendMonths'],
  });
export type ReviewInput = z.input<typeof reviewInput>;

const outcomeWords: Record<ReviewRow['recommendation'], string> = {
  confirm: 'confirmation recommended',
  extend: 'extension recommended',
  do_not_confirm: 'not confirming recommended',
};

/**
 * The manager (or HR) records a review and a recommendation: confirm, extend by some months with a
 * reason, or not confirm. It goes to HR through the approval engine; one open review per employment.
 */
export async function recordProbationReview(
  s: ScopedSession,
  employmentId: string,
  raw: ReviewInput,
): Promise<{ reviewId: string; approvalRequestId: string }> {
  requireStaff(s);
  requirePermission(s, p['joining.probation.review']);
  const parsed = reviewInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidReview');
  const input = parsed.data;
  const scope = await s.where(probationPeriodsResource, p['joining.probation.review']);
  const periods = await s.tx
    .select()
    .from(probationPeriods)
    .where(and(scope, eq(probationPeriods.employmentId, employmentId)))
    .orderBy(asc(probationPeriods.createdAt));
  const current = periods.at(-1);
  const first = periods[0];
  if (!current || !first) throw new NotFoundError();
  const t = trustedSession(s);
  const [detail] = await t.tx
    .select()
    .from(employmentDetails)
    .where(eq(employmentDetails.employmentId, employmentId));
  if (detail?.confirmationDate) throw new ConflictError('errors.joining.alreadyConfirmed');
  const [done] = await t.tx
    .select({ id: probationReviews.id })
    .from(probationReviews)
    .where(
      and(
        eq(probationReviews.employmentId, employmentId),
        eq(probationReviews.recommendation, 'do_not_confirm'),
        eq(probationReviews.status, 'applied'),
      ),
    );
  if (done) throw new ConflictError('errors.joining.alreadyDecided');
  const [open] = await t.tx
    .select({ id: probationReviews.id })
    .from(probationReviews)
    .where(
      and(
        eq(probationReviews.employmentId, employmentId),
        eq(probationReviews.status, 'awaiting_decision'),
      ),
    );
  if (open) throw new ConflictError('errors.joining.reviewOpen');
  if (input.recommendation === 'extend') {
    const settings = await loadSettings(s.tx, s.actor.orgId);
    const check = checkExtension(
      first.startDate,
      current.endDate,
      input.extendMonths!,
      settings.probationMaxTotalMonths,
    );
    if (!check.ok) throw new ConflictError('errors.joining.extensionLimit');
  }
  const [row] = await s.tx
    .insert(probationReviews)
    .values({
      orgId: s.actor.orgId,
      employmentId,
      personId: current.personId,
      legalEntityId: current.legalEntityId,
      departmentId: current.departmentId,
      periodId: current.id,
      recommendation: input.recommendation,
      extendMonths: input.recommendation === 'extend' ? input.extendMonths! : null,
      reason: input.reason,
      recordedBy: s.actor.userId,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  const name =
    (await personNames(t.tx, s.actor.orgId, [current.personId])).get(current.personId)?.name ?? '';
  const request = await submitForApproval(s, {
    entityType: PROBATION_APPROVAL,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Probation of ${name}: ${outcomeWords[input.recommendation]}`,
    facts: {
      legalEntityId: current.legalEntityId,
      departmentId: current.departmentId,
      subjectId: current.personId,
      recommendation: input.recommendation,
    },
  });
  await s.tx
    .update(probationReviews)
    .set({ approvalRequestId: request.id })
    .where(eq(probationReviews.id, row!.id));
  await s.audit({
    action: 'joining.probation.review',
    entityType: AUDIT.probation,
    entityId: row!.id,
    metadata: {
      employmentId,
      recommendation: input.recommendation,
      extendMonths: row!.extendMonths,
    },
  });
  const today = await sessionToday(s);
  const deciders = (
    await usersWithPermission(t.tx, s.actor.orgId, p['joining.probation.decide'], today)
  ).map((u) => u.id);
  await notifyQuietly(
    t,
    joiningEvents.probationReviewed,
    deciders,
    { employeeName: name },
    STAFF_LINKS.probation,
  );
  return { reviewId: row!.id, approvalRequestId: request.id };
}

/** The person who recorded the review takes it back before HR has decided. */
export async function withdrawProbationReview(s: ScopedSession, reviewId: string): Promise<void> {
  requireStaff(s);
  const [row] = await trustedSession(s)
    .tx.select()
    .from(probationReviews)
    .where(and(eq(probationReviews.orgId, s.actor.orgId), eq(probationReviews.id, reviewId)));
  if (!row || row.recordedBy !== s.actor.userId || !row.approvalRequestId)
    throw new NotFoundError();
  await withdrawRequest(s, row.approvalRequestId, { comment: null });
}

// --------------------------------------------------------------------- HR decides (approval)

/** Letters are queued here; a template that is not published yet leaves the letter waiting, never failing the decision. */
async function queueLetter(
  t: ScopedSession,
  input: { personId: string; employmentId: string; reviewId: string; kind: LetterRow['kind'] },
): Promise<void> {
  const key =
    input.kind === 'confirmation' ? TEMPLATES.confirmationLetter : TEMPLATES.extensionLetter;
  const published = await getPublishedVersion(t, key).then(
    () => true,
    () => false,
  );
  await t.tx.insert(joiningLetters).values({
    orgId: t.actor.orgId,
    personId: input.personId,
    employmentId: input.employmentId,
    reviewId: input.reviewId,
    kind: input.kind,
    status: published ? 'queued' : 'waiting_for_template',
    requestedBy: t.actor.userId,
  });
}

async function applyDecision(c: ApprovalOutcomeContext): Promise<void> {
  const { session, trusted } = c;
  requirePermission(session, p['joining.probation.decide']);
  const [review] = await trusted.tx
    .select()
    .from(probationReviews)
    .where(
      and(
        eq(probationReviews.orgId, session.actor.orgId),
        eq(probationReviews.id, c.request.entityId),
      ),
    )
    .for('update');
  if (!review || review.status !== 'awaiting_decision')
    throw new ConflictError('errors.joining.notPending');
  const periods = await trusted.tx
    .select()
    .from(probationPeriods)
    .where(eq(probationPeriods.employmentId, review.employmentId))
    .orderBy(asc(probationPeriods.createdAt));
  const current = periods.at(-1);
  const first = periods[0];
  if (!current || !first || current.id !== review.periodId)
    throw new ConflictError('errors.joining.reviewStale');
  const today = await sessionToday(session);
  const w = delegated(session, [
    'people.profile.read',
    'people.employment.manage',
    'org.person.read',
    'org.position.read',
  ]);
  const name = (await personNames(trusted.tx, session.actor.orgId, [review.personId])).get(
    review.personId,
  );
  let outcome: string;
  if (review.recommendation === 'confirm') {
    // Confirmed from the end of probation, or from today when HR confirms before it ends.
    const effective = current.endDate < today ? current.endDate : today;
    await updateEmploymentDetails(w, review.employmentId, { confirmationDate: effective });
    await queueLetter(trusted, {
      personId: review.personId,
      employmentId: review.employmentId,
      reviewId: review.id,
      kind: 'confirmation',
    });
    outcome = 'confirmed';
  } else if (review.recommendation === 'extend') {
    const settings = await loadSettings(trusted.tx, session.actor.orgId);
    const check = checkExtension(
      first.startDate,
      current.endDate,
      review.extendMonths!,
      settings.probationMaxTotalMonths,
    );
    if (!check.ok) throw new ConflictError('errors.joining.extensionLimit');
    await trusted.tx.insert(probationPeriods).values({
      orgId: session.actor.orgId,
      employmentId: review.employmentId,
      personId: review.personId,
      legalEntityId: current.legalEntityId,
      departmentId: current.departmentId,
      startDate: first.startDate,
      endDate: check.newEnd,
      effectiveFrom: today,
      source: 'extension',
      monthsAdded: review.extendMonths,
      reviewId: review.id,
      createdBy: session.actor.userId,
    });
    await queueLetter(trusted, {
      personId: review.personId,
      employmentId: review.employmentId,
      reviewId: review.id,
      kind: 'extension',
    });
    outcome = 'extended';
  } else {
    for (const hook of outcomeHooks)
      await hook(trusted, {
        reviewId: review.id,
        employmentId: review.employmentId,
        personId: review.personId,
        outcome: 'not_confirmed',
        decidedBy: session.actor.userId,
        decidedOn: today,
      });
    outcome = 'not confirmed';
  }
  await trusted.tx
    .update(probationReviews)
    .set({
      status: 'applied',
      decidedBy: session.actor.userId,
      decidedAt: new Date(),
      decisionNote: c.comment,
      updatedBy: session.actor.userId,
    })
    .where(eq(probationReviews.id, review.id));
  await session.audit({
    action: `joining.probation.${review.recommendation}`,
    entityType: AUDIT.probation,
    entityId: review.id,
    metadata: { employmentId: review.employmentId, requestId: c.request.id },
  });
  const manager = await seatOfPerson(trusted.tx, session.actor.orgId, review.personId, today).then(
    (positionId) =>
      positionId ? managerForSeat(trusted, positionId, today).catch(() => null) : null,
  );
  await notifyQuietly(
    trusted,
    joiningEvents.probationDecided,
    [review.recordedBy, manager?.userId, name?.userId],
    { employeeName: name?.name ?? '', outcome },
    STAFF_LINKS.probation,
  );
}

async function closeReview(
  c: ApprovalOutcomeContext,
  status: 'declined' | 'withdrawn',
): Promise<void> {
  const [review] = await c.trusted.tx
    .select()
    .from(probationReviews)
    .where(eq(probationReviews.id, c.request.entityId));
  if (!review || review.status !== 'awaiting_decision') return;
  await c.trusted.tx
    .update(probationReviews)
    .set({
      status,
      decidedBy: c.session.actor.userId,
      decidedAt: new Date(),
      decisionNote: c.comment,
    })
    .where(eq(probationReviews.id, review.id));
  await c.session.audit({
    action: `joining.probation.${status}`,
    entityType: AUDIT.probation,
    entityId: review.id,
    metadata: { employmentId: review.employmentId },
  });
}

defineApprovalEntity({
  entityType: PROBATION_APPROVAL,
  subject: 'person',
  onApproved: applyDecision,
  onRejected: (c) => closeReview(c, 'declined'),
  onSentBack: (c) => closeReview(c, 'declined'),
  onWithdrawn: (c) => closeReview(c, 'withdrawn'),
});

// ------------------------------------------------------------------------------------ letters

export async function letterLink(
  s: ScopedSession,
  letterId: string,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  requireStaff(s);
  const t = trustedSession(s);
  const [row] = await t.tx
    .select()
    .from(joiningLetters)
    .where(and(eq(joiningLetters.orgId, s.actor.orgId), eq(joiningLetters.id, letterId)));
  if (!row?.documentId) throw new NotFoundError();
  const [person] = await t.tx
    .select({ userId: people.userId })
    .from(people)
    .where(eq(people.id, row.personId));
  const own = person?.userId === s.actor.userId;
  if (!own) {
    requirePermission(s, p['joining.probation.read']);
    const scope = await s.where(probationPeriodsResource, p['joining.probation.read']);
    const [visible] = await s.tx
      .select({ id: probationPeriods.id })
      .from(probationPeriods)
      .where(and(scope, eq(probationPeriods.employmentId, row.employmentId)))
      .limit(1);
    if (!visible) throw new NotFoundError();
  }
  const link = await requestDownload(delegated(s, SIGNING_GRANTS), row.documentId, {}, deps);
  return { url: link.url, fileName: link.fileName };
}

export interface LetterSweepDeps extends Pick<DocumentDeps, 'store' | 'scanner'> {
  renderer: PdfRenderer;
  now?: () => Date;
}

const longDate = (date: string): string => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
};

/**
 * Makes the letters that probation decisions queued. A letter whose template is not published yet
 * waits and is tried again each run; one that fails three times in a row... is left for HR to see.
 * Safe to run twice: a letter is made once, claimed by its row.
 */
export async function runLetterSweep(
  db: Database,
  deps: LetterSweepDeps,
): Promise<{ ready: number; waiting: number; failed: number }> {
  const result = { ready: 0, waiting: 0, failed: 0 };
  const pending = await db
    .select({ id: joiningLetters.id, orgId: joiningLetters.orgId })
    .from(joiningLetters)
    .where(inArray(joiningLetters.status, ['queued', 'waiting_for_template']))
    .limit(50);
  for (const { id, orgId } of pending) {
    try {
      const outcome = await withScope(db, systemActor(orgId), async (s) => {
        const [row] = await s.tx
          .select()
          .from(joiningLetters)
          .where(eq(joiningLetters.id, id))
          .for('update', { skipLocked: true });
        if (!row || row.documentId) return 'skipped' as const;
        const key =
          row.kind === 'confirmation' ? TEMPLATES.confirmationLetter : TEMPLATES.extensionLetter;
        const published = await getPublishedVersion(s, key).then(
          (v) => v,
          () => null,
        );
        if (!published) {
          if (row.status !== 'waiting_for_template')
            await s.tx
              .update(joiningLetters)
              .set({ status: 'waiting_for_template' })
              .where(eq(joiningLetters.id, id));
          return 'waiting' as const;
        }
        const [person] = await s.tx.select().from(people).where(eq(people.id, row.personId));
        const [detail] = await s.tx
          .select()
          .from(employmentDetails)
          .where(eq(employmentDetails.employmentId, row.employmentId));
        const periods = await s.tx
          .select()
          .from(probationPeriods)
          .where(eq(probationPeriods.employmentId, row.employmentId))
          .orderBy(asc(probationPeriods.createdAt));
        const current = periods.at(-1);
        if (!person || !current) throw new NotFoundError();
        const today = await orgToday(s.tx, orgId, (deps.now ?? (() => new Date()))());
        const positions = await positionsAsOf(s, { asOf: today });
        const [job] = await s.tx
          .select({ positionId: employments.positionId })
          .from(employments)
          .where(eq(employments.id, row.employmentId));
        const place = positions.find((x) => x.positionId === job?.positionId);
        const extension = periods.find((x) => x.reviewId === row.reviewId);
        const previous = extension ? periods.at(periods.indexOf(extension) - 1) : undefined;
        const data: MergeData = {
          employeeName: person.fullName,
          employeeCode: detail?.employeeCode ?? '',
          positionTitle: place?.title ?? '',
          department: (await departmentName(s, place?.departmentId ?? null)) ?? '',
          joiningDate: longDate(periods[0]!.startDate),
          confirmationDate: detail?.confirmationDate ? longDate(detail.confirmationDate) : '',
          previousEndDate: previous ? longDate(previous.endDate) : '',
          newEndDate: extension ? longDate(extension.endDate) : '',
          extensionMonths: String(extension?.monthsAdded ?? ''),
        };
        const known = new Set(parseFields(published.version.fields).map((f) => f.key));
        for (const k of Object.keys(data)) if (!known.has(k)) delete data[k];
        const generated = await generateDocument(
          s,
          {
            templateKey: key,
            data,
            legalEntityId: current.legalEntityId!,
            departmentId: current.departmentId,
            ownerEntityType: PERSON_OWNER_TYPE,
            ownerEntityId: row.personId,
            subjectUserId: person.userId,
            title:
              row.kind === 'confirmation' ? 'Confirmation letter' : 'Probation extension letter',
            documentTypeKey: DOCUMENT_TYPES.letter,
            issueDate: today,
          },
          deps,
        );
        await s.tx
          .update(joiningLetters)
          .set({ status: 'ready', documentId: generated.documentId })
          .where(eq(joiningLetters.id, id));
        await notifyQuietly(
          s,
          joiningEvents.letterIssued,
          [person.userId],
          {
            letterName:
              row.kind === 'confirmation' ? 'confirmation letter' : 'probation extension letter',
          },
          STAFF_LINKS.welcome,
        );
        return 'ready' as const;
      });
      if (outcome === 'ready') result.ready += 1;
      if (outcome === 'waiting') result.waiting += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(
        `[joining] letter ${id} failed: ${(error as Error).name} ${(error as { code?: string }).code ?? ''}`,
      );
    }
  }
  return result;
}

async function departmentName(s: ScopedSession, id: string | null): Promise<string | null> {
  if (!id) return null;
  const [row] = await s.tx
    .select({ name: departments.name })
    .from(departments)
    .where(eq(departments.id, id));
  return row?.name ?? null;
}

// ---------------------------------------------------------------------------------- timeline

/** Probation entries on the career timeline: an extension, a decision not to confirm. Confirmation shows as the built-in one. */
export function registerProbationTimeline(): void {
  registerTimelineSource({
    key: 'joining',
    label: 'Joining and probation',
    canRead: (s) => hasPermission(s.actor, p['joining.probation.read']),
    load: async (s, personId) => {
      const t = trustedSession(s);
      const periods = await t.tx
        .select()
        .from(probationPeriods)
        .where(
          and(eq(probationPeriods.orgId, s.actor.orgId), eq(probationPeriods.personId, personId)),
        )
        .orderBy(asc(probationPeriods.createdAt));
      const out: {
        date: string;
        kind: string;
        from: string | null;
        to: string | null;
        detail: string | null;
      }[] = [];
      periods.forEach((period, i) => {
        if (period.source === 'conversion')
          out.push({
            date: period.startDate,
            kind: 'probation',
            from: null,
            to: period.endDate,
            detail: 'Probation started',
          });
        else
          out.push({
            date: period.effectiveFrom,
            kind: 'probation',
            from: periods[i - 1]?.endDate ?? null,
            to: period.endDate,
            detail: 'Probation extended',
          });
      });
      const declined = await t.tx
        .select()
        .from(probationReviews)
        .where(
          and(
            eq(probationReviews.orgId, s.actor.orgId),
            eq(probationReviews.personId, personId),
            eq(probationReviews.recommendation, 'do_not_confirm'),
            eq(probationReviews.status, 'applied'),
          ),
        );
      for (const review of declined)
        out.push({
          date: await orgToday(t.tx, s.actor.orgId, review.decidedAt ?? review.createdAt),
          kind: 'probation',
          from: null,
          to: null,
          detail: 'Not confirmed after probation',
        });
      return out;
    },
  });
}
