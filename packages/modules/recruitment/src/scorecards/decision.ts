import { z } from 'zod';
import { and, desc, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  grades,
  hiringDecisions,
  positionVersions,
  rejectionReasons,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  defineApprovalEntity,
  NotFoundError,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { referenceStatus } from '../checks/service';
import { interviewEvents } from '../interviews/events';
import {
  loadApplicationFor,
  loadApplicationUnscoped,
  notifyQuietly,
  requireStaff,
  userNames,
} from '../interviews/shared';
import { moveApplication } from '../pipeline/service';
import { sessionToday } from '../util';
import { recruitmentPermissions as p } from '../permissions';
import { getFeedback } from './service';

/*
 * REC-09 The hire or no-hire decision. A decision is a record of its own that goes through the
 * approval engine (workflow as data; the person who proposes it cannot approve it). Approved
 * "hire" moves the application to the offer stage; approved "no hire" rejects it with a reason from
 * the pipeline's list. Nothing here ever sets `hired`.
 */

export const DECISION_ENTITY = 'recruitment.hiring_decision';
export const DECISION_WORKFLOW_NAME = 'Hiring decision approval (demo)';

type DecisionRow = typeof hiringDecisions.$inferSelect;

export const proposeSchema = z
  .object({
    applicationId: z.uuid(),
    decision: z.enum(['hire', 'no_hire']),
    rationale: z.string().trim().min(10).max(2000),
    rejectionReasonId: z.uuid().nullish(),
  })
  .refine((v) => v.decision === 'hire' || Boolean(v.rejectionReasonId), {
    message: 'reasonRequired',
    path: ['rejectionReasonId'],
  });
export type ProposeInput = z.input<typeof proposeSchema>;

export interface DecisionView {
  id: string;
  decision: 'hire' | 'no_hire';
  status: DecisionRow['status'];
  rationale: string;
  rejectionReason: string | null;
  proposedById: string;
  proposedByName: string;
  proposedAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  returnedComment: string | null;
  /** The approval request (the trail and the approve/reject buttons use it). */
  requestId: string | null;
  evidence: Record<string, unknown>;
  can: { withdraw: boolean };
}

async function positionGrade(ex: Executor, orgId: string, positionId: string, today: string) {
  const [row] = await ex
    .select({ rank: grades.rank, code: grades.code })
    .from(positionVersions)
    .innerJoin(grades, eq(grades.id, positionVersions.gradeId))
    .where(
      and(
        eq(positionVersions.orgId, orgId),
        eq(positionVersions.positionId, positionId),
        lte(positionVersions.effectiveFrom, today),
        or(isNull(positionVersions.effectiveTo), sql`${positionVersions.effectiveTo} >= ${today}`),
      ),
    );
  return row ?? null;
}

/** Decisions on an application, newest first, with their approval request. */
export async function listDecisions(
  s: ScopedSession,
  applicationId: string,
): Promise<DecisionView[]> {
  await loadApplicationFor(s, applicationId, p['recruitment.scorecard.read']);
  const orgId = s.actor.orgId;
  const rows = await s.tx
    .select()
    .from(hiringDecisions)
    .where(and(eq(hiringDecisions.orgId, orgId), eq(hiringDecisions.applicationId, applicationId)))
    .orderBy(desc(hiringDecisions.createdAt));
  if (rows.length === 0) return [];
  const requests = await s.tx
    .select({
      id: approvalRequests.id,
      entityId: approvalRequests.entityId,
      createdAt: approvalRequests.createdAt,
    })
    .from(approvalRequests)
    .where(and(eq(approvalRequests.orgId, orgId), eq(approvalRequests.entityType, DECISION_ENTITY)))
    .orderBy(desc(approvalRequests.createdAt));
  const reasons = await s.tx
    .select()
    .from(rejectionReasons)
    .where(eq(rejectionReasons.orgId, orgId));
  const names = await userNames(
    s.tx,
    orgId,
    rows.flatMap((r) => [r.proposedBy, ...(r.decidedBy ? [r.decidedBy] : [])]),
  );
  return rows.map((r) => ({
    id: r.id,
    decision: r.decision as 'hire' | 'no_hire',
    status: r.status,
    rationale: r.rationale,
    rejectionReason: reasons.find((x) => x.id === r.rejectionReasonId)?.name ?? null,
    proposedById: r.proposedBy,
    proposedByName: names.get(r.proposedBy) ?? '',
    proposedAt: r.createdAt.toISOString(),
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decidedByName: r.decidedBy ? (names.get(r.decidedBy) ?? null) : null,
    returnedComment: r.returnedComment,
    requestId: requests.find((q) => q.entityId === r.id)?.id ?? null,
    evidence: r.evidence,
    can: { withdraw: r.status === 'pending' && r.proposedBy === s.actor.userId },
  }));
}

/** What a decision is built on, frozen when it is proposed (counts and averages, never the notes). */
async function evidenceOf(s: ScopedSession, applicationId: string) {
  const feedback = await getFeedback(s, applicationId);
  const rounds = feedback.interviews
    .filter((i) => i.consolidated && i.consolidated.total > 0)
    .map((i) => ({
      round: i.interview.roundName,
      scorecards: i.consolidated!.total,
      average: i.consolidated!.average,
      tally: i.consolidated!.tally,
      leaning: i.consolidated!.leaning,
    }));
  return { feedback, evidence: { rounds, overall: feedback.overall?.tally ?? null } };
}

/**
 * Proposes a decision and sends it for approval. The application must be in the interview stage,
 * the viewer must have submitted their own scorecards (so they are not working blind), at least
 * one scorecard must be in, and a hire needs the references the organisation asks for.
 */
export async function proposeDecision(
  s: ScopedSession,
  raw: ProposeInput,
): Promise<{ id: string; requestId: string }> {
  const userId = requireStaff(s);
  const parsed = proposeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      `errors.interviews.decision.${parsed.error.issues[0]?.message ?? 'invalid'}`,
    );
  }
  const input = parsed.data;
  const orgId = s.actor.orgId;
  const ctx = await loadApplicationFor(s, input.applicationId, p['recruitment.decision.propose']);
  if (ctx.stageKind !== 'interview')
    throw new ValidationError('errors.interviews.decision.notInInterview');
  const { feedback, evidence } = await evidenceOf(s, input.applicationId).catch((error) => {
    if (error instanceof NotFoundError) throw new AccessDeniedError();
    throw error;
  });
  if (!feedback.viewer.canReadAll) throw new AccessDeniedError();
  if (feedback.viewer.blind) throw new ConflictError('errors.interviews.decision.submitFirst');
  const submitted = feedback.interviews.reduce((n, i) => n + (i.consolidated?.total ?? 0), 0);
  if (submitted === 0) throw new ValidationError('errors.interviews.decision.noScorecards');
  if (input.decision === 'hire') {
    const refs = await referenceStatus(s.tx, orgId, ctx.application.id, ctx.openingId);
    if (refs.obtained < refs.required)
      throw new ValidationError('errors.interviews.decision.referencesMissing');
  }
  let reasonName: string | null = null;
  if (input.decision === 'no_hire') {
    const [reason] = await s.tx
      .select()
      .from(rejectionReasons)
      .where(
        and(
          eq(rejectionReasons.orgId, orgId),
          eq(rejectionReasons.id, input.rejectionReasonId!),
          eq(rejectionReasons.active, true),
        ),
      );
    if (!reason) throw new ValidationError('errors.interviews.decision.reasonRequired');
    reasonName = reason.name;
  }
  const [open] = await s.tx
    .select({ id: hiringDecisions.id })
    .from(hiringDecisions)
    .where(
      and(
        eq(hiringDecisions.applicationId, ctx.application.id),
        eq(hiringDecisions.status, 'pending'),
      ),
    );
  if (open) throw new ConflictError('errors.interviews.decision.alreadyOpen');

  const [row] = await s.tx
    .insert(hiringDecisions)
    .values({
      orgId,
      applicationId: ctx.application.id,
      candidateId: ctx.candidateId,
      departmentId: ctx.application.departmentId,
      legalEntityId: ctx.application.legalEntityId,
      decision: input.decision,
      rationale: input.rationale,
      rejectionReasonId: input.decision === 'no_hire' ? input.rejectionReasonId! : null,
      evidence,
      proposedBy: userId,
    })
    .returning();
  const today = await sessionToday(s);
  const grade = await positionGrade(s.tx, orgId, ctx.positionId, today);
  const request = await submitForApproval(s, {
    entityType: DECISION_ENTITY,
    entityId: row!.id,
    makerId: userId,
    title:
      `${input.decision === 'hire' ? 'Hire' : 'No hire'}: ${ctx.openingTitle} (${ctx.application.number})`.slice(
        0,
        200,
      ),
    facts: {
      departmentId: ctx.application.departmentId,
      ...(ctx.application.legalEntityId ? { legalEntityId: ctx.application.legalEntityId } : {}),
      ...(grade ? { gradeRank: grade.rank, grade: grade.code } : {}),
      decision: input.decision,
    },
  });
  await s.audit({
    action: 'recruitment.decision.propose',
    entityType: 'recruitment.application',
    entityId: ctx.application.id,
    after: {
      decisionId: row!.id,
      decision: input.decision,
      status: 'pending',
      ...(reasonName ? { reason: reasonName } : {}),
      approvalRequestId: request.id,
    },
  });
  return { id: row!.id, requestId: request.id };
}

/** The proposer takes a decision back while it is waiting for approval. */
export async function withdrawDecision(s: ScopedSession, decisionId: string): Promise<void> {
  const userId = requireStaff(s);
  const [row] = await s.tx
    .select()
    .from(hiringDecisions)
    .where(and(eq(hiringDecisions.orgId, s.actor.orgId), eq(hiringDecisions.id, decisionId)));
  if (!row) throw new NotFoundError();
  await loadApplicationFor(s, row.applicationId, p['recruitment.decision.propose']);
  if (row.proposedBy !== userId) throw new AccessDeniedError();
  if (row.status !== 'pending') throw new ConflictError('errors.interviews.decision.notPending');
  const [request] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, DECISION_ENTITY),
        eq(approvalRequests.entityId, row.id),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  if (!request) throw new NotFoundError();
  // The engine calls onWithdrawn, which writes the status and the audit entry.
  await withdrawRequest(s, request.id);
}

// ── approval outcome ─────────────────────────────────────────────────────────────────────────────

type Outcome = 'approved' | 'rejected' | 'returned' | 'withdrawn';

async function applyOutcome(ctx: ApprovalOutcomeContext, outcome: Outcome) {
  const { trusted, session, request, comment } = ctx;
  const [row] = await trusted.tx
    .select()
    .from(hiringDecisions)
    .where(
      and(eq(hiringDecisions.orgId, trusted.actor.orgId), eq(hiringDecisions.id, request.entityId)),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  await trusted.tx
    .update(hiringDecisions)
    .set({
      status: outcome,
      decidedAt: new Date(),
      decidedBy: session.actor.userId,
      ...(outcome === 'returned' ? { returnedComment: comment } : {}),
    })
    .where(eq(hiringDecisions.id, row.id));

  let applied: string | null = null;
  if (outcome === 'approved') {
    const app = await loadApplicationUnscoped(trusted.tx, trusted.actor.orgId, row.applicationId);
    if (['rejected', 'withdrawn', 'hired'].includes(app.stageKind)) {
      applied = 'application_already_closed';
    } else if (row.decision === 'hire') {
      if (app.stageKind !== 'offer') {
        await moveApplication(
          trusted,
          { applicationId: row.applicationId, toKind: 'offer', note: 'Hire decision approved' },
          { via: 'service' },
        );
      }
      applied = 'moved_to_offer';
    } else {
      await moveApplication(
        trusted,
        {
          applicationId: row.applicationId,
          toKind: 'rejected',
          reasonId: row.rejectionReasonId!,
          note: 'No-hire decision approved',
        },
        { via: 'service' },
      );
      applied = 'rejected';
    }
  }
  await trusted.audit({
    action: `recruitment.decision.${outcome}`,
    entityType: 'recruitment.application',
    entityId: row.applicationId,
    before: { status: row.status },
    after: {
      decisionId: row.id,
      decision: row.decision,
      status: outcome,
      ...(applied ? { applied } : {}),
    },
    metadata: { approvalRequestId: request.id, decidedBy: session.actor.userId },
  });
  if (outcome === 'approved' || outcome === 'rejected') {
    const app = await loadApplicationUnscoped(trusted.tx, trusted.actor.orgId, row.applicationId);
    await notifyQuietly(
      session,
      interviewEvents.decisionApplied,
      [row.proposedBy],
      {
        candidateName: app.application.fullName,
        openingTitle: app.openingTitle,
        outcome: `${outcome} (${row.decision === 'hire' ? 'hire' : 'no hire'})`,
      },
      `/staff/hiring/candidates/${row.candidateId}?application=${row.applicationId}`,
    );
  }
}

let registered = false;

/** Registers the approval entity of hiring decisions with the engine (idempotent). */
export function registerDecisionApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: DECISION_ENTITY,
    subject: 'none',
    noSubjectReason:
      'candidates are not people records until conversion; internal applicants are an open item',
    readPermission: p['recruitment.scorecard.read'],
    onApproved: (ctx) => applyOutcome(ctx, 'approved'),
    onRejected: (ctx) => applyOutcome(ctx, 'rejected'),
    onSentBack: (ctx) => applyOutcome(ctx, 'returned'),
    onWithdrawn: (ctx) => applyOutcome(ctx, 'withdrawn'),
  });
}

/** For the pending-decision badge on the board and the candidate record. */
export async function pendingDecisionIds(ex: Executor, orgId: string, applicationIds: string[]) {
  if (applicationIds.length === 0) return new Set<string>();
  const rows = await ex
    .select({ applicationId: hiringDecisions.applicationId })
    .from(hiringDecisions)
    .where(
      and(
        eq(hiringDecisions.orgId, orgId),
        eq(hiringDecisions.status, 'pending'),
        inArray(hiringDecisions.applicationId, applicationIds),
      ),
    );
  return new Set(rows.map((r) => r.applicationId));
}
