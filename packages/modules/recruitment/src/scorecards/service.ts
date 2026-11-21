import { z } from 'zod';
import { and, asc, eq, inArray, isNull } from '@solarhr/db/orm';
import {
  applicationScreening,
  candidates,
  interviewPanel,
  interviews,
  interviewScorecards,
  RECOMMENDATIONS,
  scorecardAmendments,
  type ScorecardRatings,
  type ScorecardSnapshot,
} from '@solarhr/db';
import { requestDownload } from '@solarhr/core/documents';
import {
  AccessDeniedError,
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { maskEmail, maskPhone } from '../applications/validate';
import {
  completeWhenAllSubmitted,
  loadInterviewFor,
  type InterviewView,
} from '../interviews/service';
import {
  loadApplicationFor,
  loadApplicationUnscoped,
  requireStaff,
  trustedSession,
  userNames,
} from '../interviews/shared';
import { utcToZoned } from '../interviews/time';
import { recruitmentPermissions as p } from '../permissions';
import {
  consolidate,
  type Consolidated,
  type Recommendation,
  type SubmittedCard,
} from './consolidate';
import { canOpenFeedback, canSeeOthers, type ViewerFacts } from './visibility';

/*
 * REC-09 Scorecards. Each interviewer submits their own; nobody sees another's before submitting
 * theirs; a submitted scorecard is final (the database refuses edits) and can only be amended with
 * a visible note. The consolidated view puts ratings side by side per competency.
 */

type ScorecardRow = typeof interviewScorecards.$inferSelect;

// ── the form ─────────────────────────────────────────────────────────────────────────────────────

const ratingSchema = z.object({
  rating: z.number().int().min(0).max(10),
  note: z.string().trim().max(1000).default(''),
});

export const scorecardDraftSchema = z.object({
  interviewId: z.uuid(),
  ratings: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), ratingSchema).default({}),
  recommendation: z.enum(RECOMMENDATIONS).nullish(),
  summary: z.string().trim().max(2000).nullish(),
});
export type ScorecardDraftInput = z.input<typeof scorecardDraftSchema>;

function assertRatingsFit(
  snapshot: ScorecardSnapshot | null,
  ratings: ScorecardRatings,
  complete: boolean,
) {
  if (!snapshot) throw new ValidationError('errors.interviews.scorecard.noTemplate');
  const keys = new Set(snapshot.competencies.map((c) => c.key));
  for (const [key, entry] of Object.entries(ratings)) {
    if (!keys.has(key)) throw new ValidationError('errors.interviews.scorecard.unknownCompetency');
    if (entry.rating < snapshot.scaleMin || entry.rating > snapshot.scaleMax) {
      throw new ValidationError('errors.interviews.scorecard.outOfScale');
    }
  }
  if (complete && !snapshot.competencies.every((c) => ratings[c.key])) {
    throw new ValidationError('errors.interviews.scorecard.incomplete');
  }
}

async function ownSeat(s: ScopedSession, interviewId: string) {
  const userId = requireStaff(s);
  const { row, member } = await loadInterviewFor(s, interviewId);
  if (!member) throw new AccessDeniedError();
  return { userId, row };
}

const WRITABLE = ['scheduled', 'completed'];

/** Saves the interviewer's work in progress. A submitted scorecard is final. */
export async function saveScorecardDraft(
  s: ScopedSession,
  raw: ScorecardDraftInput,
): Promise<{ scorecardId: string }> {
  const input = scorecardDraftSchema.parse(raw);
  const { userId, row } = await ownSeat(s, input.interviewId);
  if (!WRITABLE.includes(row.status)) throw new ConflictError('errors.interviews.scorecard.closed');
  assertRatingsFit(row.scorecardSnapshot, input.ratings, false);
  const [existing] = await s.tx
    .select()
    .from(interviewScorecards)
    .where(
      and(
        eq(interviewScorecards.interviewId, row.id),
        eq(interviewScorecards.interviewerUserId, userId),
      ),
    )
    .for('update');
  if (existing?.status === 'submitted')
    throw new ConflictError('errors.interviews.scorecard.submitted');
  const values = {
    ratings: input.ratings,
    recommendation: input.recommendation ?? null,
    summary: input.summary?.trim() || null,
  };
  if (existing) {
    await s.tx
      .update(interviewScorecards)
      .set(values)
      .where(eq(interviewScorecards.id, existing.id));
    return { scorecardId: existing.id };
  }
  const [created] = await s.tx
    .insert(interviewScorecards)
    .values({ orgId: s.actor.orgId, interviewId: row.id, interviewerUserId: userId, ...values })
    .returning({ id: interviewScorecards.id });
  return { scorecardId: created!.id };
}

/** Submits the interviewer's scorecard: every competency rated, a recommendation, and it is final. */
export async function submitScorecard(
  s: ScopedSession,
  raw: ScorecardDraftInput,
): Promise<{ scorecardId: string; interviewCompleted: boolean }> {
  const input = scorecardDraftSchema.parse(raw);
  if (!input.recommendation)
    throw new ValidationError('errors.interviews.scorecard.recommendationRequired');
  const { userId, row } = await ownSeat(s, input.interviewId);
  if (!WRITABLE.includes(row.status)) throw new ConflictError('errors.interviews.scorecard.closed');
  assertRatingsFit(row.scorecardSnapshot, input.ratings, true);
  const [existing] = await s.tx
    .select()
    .from(interviewScorecards)
    .where(
      and(
        eq(interviewScorecards.interviewId, row.id),
        eq(interviewScorecards.interviewerUserId, userId),
      ),
    )
    .for('update');
  if (existing?.status === 'submitted')
    throw new ConflictError('errors.interviews.scorecard.submitted');
  const values = {
    status: 'submitted',
    ratings: input.ratings,
    recommendation: input.recommendation,
    summary: input.summary?.trim() || null,
    submittedAt: new Date(),
  };
  let id: string;
  if (existing) {
    await s.tx
      .update(interviewScorecards)
      .set(values)
      .where(eq(interviewScorecards.id, existing.id));
    id = existing.id;
  } else {
    const [created] = await s.tx
      .insert(interviewScorecards)
      .values({ orgId: s.actor.orgId, interviewId: row.id, interviewerUserId: userId, ...values })
      .returning({ id: interviewScorecards.id });
    id = created!.id;
  }
  // The audit entry names the recommendation, never the notes.
  await s.audit({
    action: 'recruitment.scorecard.submit',
    entityType: 'recruitment.interview',
    entityId: row.id,
    after: { scorecardId: id, recommendation: input.recommendation, status: 'submitted' },
  });
  const ctx = await loadApplicationUnscoped(s.tx, s.actor.orgId, row.applicationId);
  const interviewCompleted = await completeWhenAllSubmitted(s, row.id, {
    candidateName: ctx.application.fullName,
    roundName: row.roundName,
    openingTitle: ctx.openingTitle,
  });
  return { scorecardId: id, interviewCompleted };
}

export const amendSchema = z.object({
  scorecardId: z.uuid(),
  note: z.string().trim().min(3).max(2000),
});

/** A submitted scorecard stays as it was; the author adds a note that is shown next to it. */
export async function amendScorecard(s: ScopedSession, raw: z.input<typeof amendSchema>) {
  const userId = requireStaff(s);
  const input = amendSchema.parse(raw);
  const [card] = await s.tx
    .select()
    .from(interviewScorecards)
    .where(
      and(
        eq(interviewScorecards.orgId, s.actor.orgId),
        eq(interviewScorecards.id, input.scorecardId),
      ),
    );
  if (!card || card.interviewerUserId !== userId) throw new NotFoundError();
  if (card.status !== 'submitted')
    throw new ConflictError('errors.interviews.scorecard.notSubmitted');
  const [row] = await s.tx
    .insert(scorecardAmendments)
    .values({ orgId: s.actor.orgId, scorecardId: card.id, note: input.note, authorUserId: userId })
    .returning({ id: scorecardAmendments.id });
  await s.audit({
    action: 'recruitment.scorecard.amend',
    entityType: 'recruitment.interview',
    entityId: card.interviewId,
    after: { scorecardId: card.id, amendmentId: row!.id },
  });
  return { id: row!.id };
}

// ── feedback views ───────────────────────────────────────────────────────────────────────────────

export interface ScorecardCardView {
  scorecardId: string;
  interviewerId: string;
  interviewerName: string;
  status: 'draft' | 'submitted';
  recommendation: Recommendation | null;
  ratings: ScorecardRatings;
  summary: string | null;
  submittedAt: string | null;
  amendments: { id: string; note: string; at: string }[];
  mine: boolean;
}

export interface InterviewFeedback {
  interview: Pick<
    InterviewView,
    'id' | 'roundName' | 'status' | 'localDate' | 'localTime' | 'panel' | 'scorecards' | 'mode'
  >;
  snapshot: ScorecardSnapshot | null;
  /** Other people's scorecards are hidden until the viewer has submitted theirs. */
  hiddenUntilSubmitted: boolean;
  cards: ScorecardCardView[];
  consolidated: Consolidated | null;
  mineStatus: 'none' | 'draft' | 'submitted';
}

export interface Feedback {
  interviews: InterviewFeedback[];
  /** Recommendations across all visible, submitted scorecards. */
  overall: Consolidated | null;
  viewer: { canReadAll: boolean; blind: boolean };
}

async function viewerFacts(s: ScopedSession, applicationId: string): Promise<ViewerFacts> {
  const userId = s.actor.userId;
  let canReadAll = false;
  if (hasPermission(s.actor, p['recruitment.scorecard.read'])) {
    try {
      await loadApplicationFor(s, applicationId, p['recruitment.scorecard.read']);
      canReadAll = true;
    } catch (error) {
      if (!(error instanceof NotFoundError || error instanceof AccessDeniedError)) throw error;
    }
  }
  const seats = new Set<string>();
  const pending = new Set<string>();
  if (userId && hasPermission(s.actor, p['recruitment.interview.participate'])) {
    const rows = await s.tx
      .select({ id: interviews.id, status: interviews.status })
      .from(interviews)
      .innerJoin(
        interviewPanel,
        and(
          eq(interviewPanel.interviewId, interviews.id),
          eq(interviewPanel.userId, userId),
          isNull(interviewPanel.removedAt),
        ),
      )
      .where(and(eq(interviews.orgId, s.actor.orgId), eq(interviews.applicationId, applicationId)));
    const submitted = rows.length
      ? await s.tx
          .select({ interviewId: interviewScorecards.interviewId })
          .from(interviewScorecards)
          .where(
            and(
              eq(interviewScorecards.interviewerUserId, userId),
              eq(interviewScorecards.status, 'submitted'),
              inArray(
                interviewScorecards.interviewId,
                rows.map((r) => r.id),
              ),
            ),
          )
      : [];
    const done = new Set(submitted.map((r) => r.interviewId));
    for (const r of rows) {
      seats.add(r.id);
      if (WRITABLE.includes(r.status) && !done.has(r.id)) pending.add(r.id);
    }
  }
  return { canReadAll, seats, pending };
}

/**
 * Every interview of the application with the scorecards the viewer may read, and the
 * consolidated view over them. HR reads all submitted scorecards; a panel member reads their own
 * interviews' scorecards after submitting theirs; nobody reads another's before submitting.
 */
export async function getFeedback(s: ScopedSession, applicationId: string): Promise<Feedback> {
  const userId = s.actor.userId;
  const viewer = await viewerFacts(s, applicationId);
  if (!canOpenFeedback(viewer)) throw new NotFoundError();
  const orgId = s.actor.orgId;
  const interviewRows = await s.tx
    .select()
    .from(interviews)
    .where(and(eq(interviews.orgId, orgId), eq(interviews.applicationId, applicationId)))
    .orderBy(asc(interviews.startsAt));
  const visible = interviewRows.filter((i) => viewer.canReadAll || viewer.seats.has(i.id));
  const ids = visible.map((i) => i.id);
  const [panel, cards] = ids.length
    ? await Promise.all([
        s.tx
          .select()
          .from(interviewPanel)
          .where(and(inArray(interviewPanel.interviewId, ids), isNull(interviewPanel.removedAt))),
        s.tx
          .select()
          .from(interviewScorecards)
          .where(inArray(interviewScorecards.interviewId, ids)),
      ])
    : [[], [] as ScorecardRow[]];
  const amendments = cards.length
    ? await s.tx
        .select()
        .from(scorecardAmendments)
        .where(
          inArray(
            scorecardAmendments.scorecardId,
            cards.map((c) => c.id),
          ),
        )
        .orderBy(asc(scorecardAmendments.createdAt))
    : [];
  const names = await userNames(s.tx, orgId, [
    ...panel.map((m) => m.userId),
    ...cards.map((c) => c.interviewerUserId),
  ]);
  const all: SubmittedCard[] = [];
  const out: InterviewFeedback[] = visible.map((i) => {
    const members = panel.filter((m) => m.interviewId === i.id);
    const seeOthers = canSeeOthers(viewer, i.id);
    const forThis = cards.filter((c) => c.interviewId === i.id);
    const shown = forThis.filter(
      (c) => c.interviewerUserId === userId || (seeOthers && c.status === 'submitted'),
    );
    const submittedShown = shown.filter(
      (c): c is ScorecardRow & { recommendation: Recommendation } =>
        c.status === 'submitted' && c.recommendation !== null,
    );
    const toSubmitted = (c: (typeof submittedShown)[number]): SubmittedCard => ({
      scorecardId: c.id,
      interviewerId: c.interviewerUserId,
      interviewerName: names.get(c.interviewerUserId) ?? '',
      recommendation: c.recommendation,
      ratings: c.ratings,
    });
    const consolidatedCards = seeOthers
      ? submittedShown
      : submittedShown.filter((c) => c.interviewerUserId === userId);
    if (seeOthers) all.push(...submittedShown.map(toSubmitted));
    const mine = forThis.find((c) => c.interviewerUserId === userId);
    return {
      interview: {
        id: i.id,
        roundName: i.roundName,
        status: i.status as InterviewView['status'],
        mode: i.mode as InterviewView['mode'],
        localDate: utcToZoned(i.startsAt, i.timeZone).date,
        localTime: utcToZoned(i.startsAt, i.timeZone).time,
        panel: members.map((m) => ({
          userId: m.userId,
          name: names.get(m.userId) ?? '',
          isLead: m.isLead,
        })),
        scorecards: {
          submitted: forThis.filter(
            (c) =>
              c.status === 'submitted' && members.some((m) => m.userId === c.interviewerUserId),
          ).length,
          total: members.length,
        },
      },
      snapshot: i.scorecardSnapshot,
      hiddenUntilSubmitted: !seeOthers && (viewer.pending.size > 0 || !viewer.canReadAll),
      cards: shown.map((c) => ({
        scorecardId: c.id,
        interviewerId: c.interviewerUserId,
        interviewerName: names.get(c.interviewerUserId) ?? '',
        status: c.status as 'draft' | 'submitted',
        recommendation: (c.recommendation as Recommendation | null) ?? null,
        ratings: c.ratings,
        summary: c.summary,
        submittedAt: c.submittedAt?.toISOString() ?? null,
        amendments: amendments
          .filter((a) => a.scorecardId === c.id)
          .map((a) => ({ id: a.id, note: a.note, at: a.createdAt.toISOString() })),
        mine: c.interviewerUserId === userId,
      })),
      consolidated: i.scorecardSnapshot
        ? consolidate(i.scorecardSnapshot.competencies, consolidatedCards.map(toSubmitted))
        : null,
      mineStatus: (mine?.status ?? 'none') as 'none' | 'draft' | 'submitted',
    };
  });
  return {
    interviews: out,
    overall: all.length > 0 ? consolidate([], all) : null,
    viewer: { canReadAll: viewer.canReadAll, blind: viewer.pending.size > 0 },
  };
}

// ── what a panel member may see of the candidate ─────────────────────────────────────────────────

export interface PanelCandidateView {
  fullName: string;
  applicationNumber: string;
  openingTitle: string;
  totalExperienceYears: string | null;
  currentLocation: string | null;
  noticePeriodDays: number | null;
  solarExperience: boolean | null;
  solarExperienceYears: string | null;
  experienceSummary: string | null;
  skills: string[];
  hasResume: boolean;
  /** Contact details are for HR: a panel member sees them masked, or not at all. */
  contact: { phone: string | null; email: string | null };
  screening: {
    answers: { key: string; answer: string }[];
    failures: { question: string; reason: string }[];
  } | null;
}

/**
 * The profile and resume of the person being interviewed, for a panel member: no phone, no
 * e-mail (HR, with the contact permission, sees them masked or in full as elsewhere).
 */
export async function getPanelCandidate(
  s: ScopedSession,
  interviewId: string,
): Promise<PanelCandidateView> {
  const { row, level } = await loadInterviewFor(s, interviewId);
  const orgId = s.actor.orgId;
  const ctx = await loadApplicationUnscoped(s.tx, orgId, row.applicationId);
  const a = ctx.application;
  const [candidate] = await s.tx
    .select({ skills: candidates.skills })
    .from(candidates)
    .where(eq(candidates.id, row.candidateId));
  const [screening] = await s.tx
    .select()
    .from(applicationScreening)
    .where(eq(applicationScreening.applicationId, a.id));
  const stored =
    (a.extraAnswers as { screening?: Record<string, string | number> }).screening ?? {};
  const contactAllowed =
    level === 'hr' && hasPermission(s.actor, p['recruitment.application.contact.read']);
  return {
    fullName: a.fullName,
    applicationNumber: a.number,
    openingTitle: ctx.openingTitle,
    totalExperienceYears: a.totalExperienceYears,
    currentLocation: a.currentLocation,
    noticePeriodDays: a.noticePeriodDays,
    solarExperience: a.solarExperience,
    solarExperienceYears: a.solarExperienceYears,
    experienceSummary: a.experienceSummary,
    skills: candidate?.skills ?? [],
    hasResume: a.resumeDocumentId !== null,
    contact: contactAllowed
      ? { phone: a.phone, email: a.email }
      : level === 'hr'
        ? { phone: maskPhone(a.phone), email: a.email ? maskEmail(a.email) : null }
        : { phone: null, email: null },
    screening: Object.keys(stored).length
      ? {
          answers: Object.entries(stored).map(([key, answer]) => ({ key, answer: String(answer) })),
          failures: (screening?.failures ?? []).map((f) => ({
            question: f.question,
            reason: f.reason,
          })),
        }
      : null,
  };
}

/** A short-lived signed link to the resume for a panel member (checked against the panel, not the document scope). */
export async function getPanelResumeLink(s: ScopedSession, interviewId: string) {
  const { row } = await loadInterviewFor(s, interviewId);
  const ctx = await loadApplicationUnscoped(s.tx, s.actor.orgId, row.applicationId);
  if (!ctx.application.resumeDocumentId) throw new NotFoundError();
  const link = await requestDownload(trustedSession(s), ctx.application.resumeDocumentId);
  await s.audit({
    action: 'recruitment.interview.resume_view',
    entityType: 'recruitment.interview',
    entityId: row.id,
    after: { applicationId: ctx.application.id },
  });
  return link;
}
