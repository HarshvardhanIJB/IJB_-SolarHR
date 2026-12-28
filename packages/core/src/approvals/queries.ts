import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  not,
  or,
  sql,
  type SQL,
} from '@solarhr/db/orm';
import {
  approvalActions,
  approvalAssignments,
  approvalRequests,
  approvalRequestSteps,
  users,
} from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError } from '../errors';
import { activeDelegationsTo, orgBusinessDate } from './delegations';
import { getVisibleRequest, NO_OTHER_APPROVER } from './engine';
import { notHiddenFromSubject, notSubjectOfRequest, subjectUserIds } from './subject';
import {
  approvalRequestsResource,
  entityTypesWithCurrentSubjects,
  type ApprovalRequestRow,
} from './registry';

/*
 * Read side of the engine: the inbox (pending approvals of the actor, including those they hold
 * through a delegation), one request with its steps and trail, the actor's own submissions, and
 * a scoped search for authorised readers. Facts stay in their JSON form (bigint as {$bigint}).
 */

function requireUser(s: ScopedSession): string {
  if (!s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

/**
 * Pending assignments the actor may act on now: their own and their delegators'. Never a request
 * the actor made, submitted or is the subject of, nor one held for its subject (a delegate never
 * acts for the person a request is about, even on an assignment made before the subject rule).
 */
async function inboxCondition(s: ScopedSession, at: Date): Promise<SQL> {
  const me = requireUser(s);
  const delegations = await activeDelegationsTo(s, me, await orgBusinessDate(s, at));
  const who = or(
    eq(approvalAssignments.approverId, me),
    ...delegations.map((d) =>
      and(
        eq(approvalAssignments.approverId, d.delegatorId),
        d.entityTypes ? inArray(approvalRequests.entityType, d.entityTypes) : undefined,
      ),
    ),
  );
  const stored = and(
    eq(approvalAssignments.orgId, s.actor.orgId),
    eq(approvalAssignments.status, 'pending'),
    eq(approvalRequestSteps.status, 'active'),
    eq(approvalRequests.status, 'pending'),
    ne(approvalRequests.makerId, me),
    or(isNull(approvalRequests.submittedBy), ne(approvalRequests.submittedBy, me)),
    notSubjectOfRequest(sql`${me}::uuid`),
    notSubjectOfRequest(approvalAssignments.approverId),
    who,
  )!;
  return and(stored, await notCurrentSubject(s, me, stored))!;
}

/**
 * For entities whose subject can change after submission (`currentSubjects`, e.g. the holder of a
 * seat), the same check the decision makes: rows where the actor, or the approver they would act
 * for, is the subject now are left out. Only those entities' rows are loaded, so it stays cheap.
 */
async function notCurrentSubject(
  s: ScopedSession,
  me: string,
  stored: SQL,
): Promise<SQL | undefined> {
  const types = entityTypesWithCurrentSubjects();
  if (types.length === 0) return undefined;
  const rows = await s.tx
    .select({ request: approvalRequests, approverId: approvalAssignments.approverId })
    .from(approvalAssignments)
    .innerJoin(approvalRequestSteps, eq(approvalRequestSteps.id, approvalAssignments.requestStepId))
    .innerJoin(approvalRequests, eq(approvalRequests.id, approvalAssignments.requestId))
    .where(and(stored, inArray(approvalRequests.entityType, types)));
  const subjects = new Map<string, Set<string>>();
  const hidden: SQL[] = [];
  for (const { request, approverId } of rows) {
    let subject = subjects.get(request.id);
    if (!subject) {
      subject = await subjectUserIds(s, request);
      subjects.set(request.id, subject);
    }
    if (subject.has(me) || subject.has(approverId)) {
      hidden.push(
        and(eq(approvalRequests.id, request.id), eq(approvalAssignments.approverId, approverId))!,
      );
    }
  }
  return hidden.length > 0 ? not(or(...hidden)!) : undefined;
}

export interface InboxCounts {
  total: number;
  byEntityType: { entityType: string; count: number }[];
}

export async function inboxCounts(s: ScopedSession, at: Date = new Date()): Promise<InboxCounts> {
  const rows = await s.tx
    .select({ entityType: approvalRequests.entityType, count: countDistinct(approvalRequests.id) })
    .from(approvalAssignments)
    .innerJoin(approvalRequestSteps, eq(approvalRequestSteps.id, approvalAssignments.requestStepId))
    .innerJoin(approvalRequests, eq(approvalRequests.id, approvalAssignments.requestId))
    .where(await inboxCondition(s, at))
    .groupBy(approvalRequests.entityType)
    .orderBy(asc(approvalRequests.entityType));
  return {
    total: rows.reduce((sum, row) => sum + row.count, 0),
    byEntityType: rows,
  };
}

export interface InboxItem {
  assignmentId: string;
  requestId: string;
  entityType: string;
  entityId: string;
  title: string;
  stepOrder: number;
  stepName: string;
  slaDueAt: Date | null;
  submittedAt: Date;
  makerId: string;
  /** Set when the item is in the inbox through a delegation. */
  onBehalfOfId: string | null;
}

export async function listInbox(
  s: ScopedSession,
  options: {
    entityType?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
    at?: Date | undefined;
  } = {},
): Promise<InboxItem[]> {
  const me = requireUser(s);
  const rows = await s.tx
    .select({
      assignmentId: approvalAssignments.id,
      approverId: approvalAssignments.approverId,
      requestId: approvalRequests.id,
      entityType: approvalRequests.entityType,
      entityId: approvalRequests.entityId,
      title: approvalRequests.title,
      stepOrder: approvalRequestSteps.stepOrder,
      stepName: approvalRequestSteps.name,
      slaDueAt: approvalRequestSteps.slaDueAt,
      submittedAt: approvalRequests.submittedAt,
      makerId: approvalRequests.makerId,
    })
    .from(approvalAssignments)
    .innerJoin(approvalRequestSteps, eq(approvalRequestSteps.id, approvalAssignments.requestStepId))
    .innerJoin(approvalRequests, eq(approvalRequests.id, approvalAssignments.requestId))
    .where(
      and(
        await inboxCondition(s, options.at ?? new Date()),
        options.entityType ? eq(approvalRequests.entityType, options.entityType) : undefined,
      ),
    )
    .orderBy(asc(approvalRequests.submittedAt), asc(approvalAssignments.id))
    .limit(options.limit ?? 50)
    .offset(options.offset ?? 0);
  return rows.map(({ approverId, ...row }) => ({
    ...row,
    onBehalfOfId: approverId === me ? null : approverId,
  }));
}

async function namesOf(s: ScopedSession, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, wanted)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

export interface TrailItem {
  seq: string;
  round: number;
  stepOrder: number | null;
  action: string;
  actorId: string | null;
  actorName: string | null;
  onBehalfOfId: string | null;
  onBehalfOfName: string | null;
  comment: string | null;
  metadata: unknown;
  occurredAt: Date;
}

/** The approval trail of a request in order (oldest first). Callers check visibility first. */
export async function readTrail(s: ScopedSession, requestId: string): Promise<TrailItem[]> {
  const rows = await s.tx
    .select()
    .from(approvalActions)
    .where(and(eq(approvalActions.orgId, s.actor.orgId), eq(approvalActions.requestId, requestId)))
    .orderBy(asc(approvalActions.seq));
  const names = await namesOf(
    s,
    rows.flatMap((row) => [row.actorId, row.onBehalfOfId]),
  );
  return rows.map((row) => ({
    seq: row.seq.toString(),
    round: row.round,
    stepOrder: row.stepOrder,
    action: row.action,
    actorId: row.actorId,
    actorName: row.actorId ? (names.get(row.actorId) ?? null) : null,
    onBehalfOfId: row.onBehalfOfId,
    onBehalfOfName: row.onBehalfOfId ? (names.get(row.onBehalfOfId) ?? null) : null,
    comment: row.comment,
    metadata: row.metadata,
    occurredAt: row.occurredAt,
  }));
}

/** One request with its steps (all rounds), assignments, trail and what the actor may do. */
export async function getRequestDetail(s: ScopedSession, id: string, at: Date = new Date()) {
  const request = await getVisibleRequest(s, id, at);
  const steps = await s.tx
    .select()
    .from(approvalRequestSteps)
    .where(
      and(
        eq(approvalRequestSteps.orgId, s.actor.orgId),
        eq(approvalRequestSteps.requestId, request.id),
      ),
    )
    .orderBy(asc(approvalRequestSteps.round), asc(approvalRequestSteps.stepOrder));
  const assignments = await s.tx
    .select()
    .from(approvalAssignments)
    .where(
      and(
        eq(approvalAssignments.orgId, s.actor.orgId),
        eq(approvalAssignments.requestId, request.id),
      ),
    )
    .orderBy(asc(approvalAssignments.createdAt));
  const names = await namesOf(
    s,
    assignments.flatMap((a) => [a.approverId, a.actedBy]).concat(request.makerId),
  );
  const me = s.actor.userId;
  const actionable = me
    ? (await listInbox(s, { at, limit: 500 })).filter((item) => item.requestId === request.id)
    : [];
  const trail = await readTrail(s, request.id);
  // The active step waits with nobody because a separate-user rule ruled out everyone who could
  // have taken it (maker, submitter, subject or an earlier approver).
  const active = steps.find((step) => step.round === request.round && step.status === 'active');
  // The latest "nobody assigned" of the active step, whatever came after it (a reminder, an
  // escalation that found nobody): the state lasts until someone is assigned.
  const unassigned = active
    ? [...trail]
        .reverse()
        .find(
          (item) =>
            item.round === request.round &&
            item.stepOrder === active.stepOrder &&
            item.action === 'step_unassigned',
        )
    : undefined;
  const noOtherApprover =
    request.status === 'pending' &&
    !!active &&
    !assignments.some((a) => a.requestStepId === active.id && a.status === 'pending') &&
    (unassigned?.metadata as { reason?: string } | null | undefined)?.reason === NO_OTHER_APPROVER;
  return {
    request: { ...request, makerName: names.get(request.makerId) ?? null },
    steps,
    assignments: assignments.map((a) => ({
      ...a,
      approverName: names.get(a.approverId) ?? null,
      actedByName: a.actedBy ? (names.get(a.actedBy) ?? null) : null,
    })),
    trail,
    /** True when a separate-user rule (maker, submitter, subject, earlier approver) left nobody. */
    noOtherApprover,
    can: {
      decide: actionable.length > 0,
      onBehalfOf: actionable.map((item) => item.onBehalfOfId).filter(Boolean) as string[],
      withdraw:
        (request.makerId === me || request.submittedBy === me) &&
        (request.status === 'pending' || request.status === 'sent_back'),
      resubmit:
        (request.makerId === me || request.submittedBy === me) && request.status === 'sent_back',
    },
  };
}

/** Requests the actor made or submitted, newest first. */
export async function listMyRequests(
  s: ScopedSession,
  options: {
    status?: ApprovalRequestRow['status'] | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  } = {},
): Promise<ApprovalRequestRow[]> {
  const me = requireUser(s);
  return s.tx
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        or(eq(approvalRequests.makerId, me), eq(approvalRequests.submittedBy, me)),
        options.status ? eq(approvalRequests.status, options.status) : undefined,
      ),
    )
    .orderBy(desc(approvalRequests.submittedAt))
    .limit(options.limit ?? 50)
    .offset(options.offset ?? 0);
}

/** Requests in the actor's scope for approvals.request.read (authorised readers, e.g. HR). */
export async function searchRequests(
  s: ScopedSession,
  options: {
    status?: ApprovalRequestRow['status'] | undefined;
    entityType?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  } = {},
) {
  const me = requireUser(s);
  return s.list(approvalRequestsResource, {
    where: and(
      notHiddenFromSubject(me),
      options.status ? eq(approvalRequests.status, options.status) : undefined,
      options.entityType ? eq(approvalRequests.entityType, options.entityType) : undefined,
    ),
    // The id settles ties, so that paging through neither repeats nor skips a request.
    orderBy: [desc(approvalRequests.submittedAt), desc(approvalRequests.id)],
    limit: options.limit ?? 50,
    offset: options.offset ?? 0,
  });
}

/** Number of open requests the actor made (for badges). */
export async function countMyOpenRequests(s: ScopedSession): Promise<number> {
  const me = requireUser(s);
  const [row] = await s.tx
    .select({ value: count() })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.makerId, me),
        inArray(approvalRequests.status, ['pending', 'sent_back']),
      ),
    );
  return row?.value ?? 0;
}
