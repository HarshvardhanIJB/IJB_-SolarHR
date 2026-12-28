import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  approvalActions,
  approvalAssignments,
  approvalRequests,
  approvalRequestSteps,
  approvalWorkflows,
  users,
} from '@solarhr/db';
import { loadActor, systemActor } from '../access/actor';
import { ScopedSession, withScope } from '../access/scope';
import { getFieldCipher } from '../crypto/sensitive';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import { assertNoSensitiveText } from '../notifications/guard';
import { notify } from '../notifications/service';
import type { NotificationEvent } from '../notifications/events';
import {
  activeDelegationsTo,
  delegationCovers,
  mayReceiveApprovals,
  orgBusinessDate,
} from './delegations';
import { approvalEvents } from './events';
import { decodeFacts, encodeFacts, stepApplies, type ApprovalFacts } from './facts';
import {
  approvalPermissions,
  approvalRequestsResource,
  findApprovalEntity,
  getApprovalEntity,
  type ApprovalEntityDef,
  type ApprovalRequestRow,
} from './registry';
import { resolveRule, type ApproverRule } from './resolution';
import { hiddenFromViewer, notSubjectOfRequest, subjectUserIds } from './subject';
import { findActiveWorkflow, getWorkflowSteps, type WorkflowRow } from './workflows';

/*
 * The approval engine (CORE-05). Modules attach with one call:
 *
 *   await submitForApproval(s, { entityType: 'leave.request', entityId, makerId, title, facts });
 *
 * and react to the outcome through the handlers registered with defineApprovalEntity. Every
 * action locks the request row, appends to the approval trail and writes an audit row in the
 * caller's transaction. Maker-checker is enforced here, on the server, for every path: the maker
 * and the submitter are never assigned, and can never act — directly, through a role, through a
 * delegation, by reassignment or by escalation. The same holds for the request's subject (the
 * person it is about, see subject.ts): never assigned, never in their inbox, refused at decision,
 * and nobody acts for them through a delegation. When the subject was the only one who could take
 * a step, the step goes to the fallback role, then to the organisation's administrators; if
 * nobody is left it waits, the trail says why, and the maker is told (never auto-approval).
 */

export type StepRow = typeof approvalRequestSteps.$inferSelect;
export type AssignmentRow = typeof approvalAssignments.$inferSelect;
export type ApprovalActionKind = (typeof approvalActions.$inferInsert)['action'];

export interface ActionOptions {
  /** Injected clock (tests, jobs). Defaults to now. */
  now?: Date;
}

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────

const FALLBACK_STEP_NAME = 'approvals.step.fallback';

/**
 * The organisation's administrators: the last route when the separate-user rules (maker,
 * submitter, earlier approvers, subject) leave nobody.
 */
const ORG_ADMIN_ROLE_KEY = 'admin';

/** Trail metadata `reason` when the subject rule changed a step's route. */
export const SUBJECT_EXCLUDED = 'subjectExcluded';
/**
 * Trail metadata `reason` when the other separate-user rules (maker, submitter, earlier
 * approvers) sent a step to the administrators.
 */
export const SEPARATE_USER = 'separateUser';
/**
 * Trail metadata `reason` on `step_unassigned` when someone could have taken the step but a
 * separate-user rule (maker, submitter, earlier approver or subject) removed them, and nobody else
 * was left.
 */
export const NO_OTHER_APPROVER = 'noOtherApprover';
/**
 * Trail metadata `reason` on `escalate` when the step still has pending assignees and the
 * escalation found nobody else to add (targets already assigned or removed by a separate-user
 * rule). Administrators are not reached then: someone can approve, they are only slow.
 */
export const NO_ELIGIBLE_TARGET = 'noEligibleTarget';
const SUBJECT_CHECKER = 'errors.approvals.subjectChecker';

function requireUser(s: ScopedSession): string {
  if (!s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

async function lockRequest(s: ScopedSession, id: string): Promise<ApprovalRequestRow> {
  const [row] = await s.tx
    .select()
    .from(approvalRequests)
    .where(and(eq(approvalRequests.orgId, s.actor.orgId), eq(approvalRequests.id, id)))
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

async function loadWorkflow(s: ScopedSession, id: string): Promise<WorkflowRow> {
  const [row] = await s.tx
    .select()
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, s.actor.orgId), eq(approvalWorkflows.id, id)));
  if (!row) throw new NotFoundError();
  return row;
}

async function userName(s: ScopedSession, id: string | null): Promise<string> {
  if (!id) return '';
  const [row] = await s.tx
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), eq(users.id, id)));
  return row?.name ?? '';
}

interface TrailEntry {
  action: ApprovalActionKind;
  at: Date;
  stepOrder?: number | null;
  onBehalfOfId?: string | null;
  comment?: string | null;
  metadata?: Record<string, unknown>;
  /** Request status before and after, for status-changing actions. */
  status?: { before: string; after: string };
  /** The engine acted by itself (a route change), not the session's user. */
  system?: boolean;
}

/** Appends to the approval trail and writes the audit row (against the module's record). */
async function record(s: ScopedSession, request: ApprovalRequestRow, entry: TrailEntry) {
  await s.tx.insert(approvalActions).values({
    orgId: s.actor.orgId,
    requestId: request.id,
    round: request.round,
    stepOrder: entry.stepOrder ?? null,
    action: entry.action,
    actorId: entry.system ? null : s.actor.userId,
    onBehalfOfId: entry.onBehalfOfId ?? null,
    comment: entry.comment ?? null,
    metadata: entry.metadata ?? null,
    occurredAt: entry.at,
  });
  // A route change the engine made is the system's, not the user whose action happened to cause it.
  await (entry.system ? trustedSession(s) : s).audit({
    action: `approval.${entry.action}`,
    entityType: request.entityType,
    entityId: request.entityId,
    ...(entry.status
      ? { before: { status: entry.status.before }, after: { status: entry.status.after } }
      : {}),
    metadata: {
      requestId: request.id,
      round: request.round,
      ...(entry.stepOrder ? { stepOrder: entry.stepOrder } : {}),
      ...(entry.onBehalfOfId ? { onBehalfOfId: entry.onBehalfOfId } : {}),
      ...(entry.metadata ?? {}),
    },
  });
}

async function notifyAbout(
  s: ScopedSession,
  event: NotificationEvent,
  request: ApprovalRequestRow,
  recipients: readonly (string | null)[],
  vars: { stepName?: string; actorName?: string } = {},
) {
  const ids = recipients.filter((id): id is string => Boolean(id));
  if (ids.length === 0) return;
  await notify(s, {
    event,
    recipients: ids,
    vars: { title: request.title, stepName: vars.stepName ?? '', actorName: vars.actorName ?? '' },
    link: { entityType: 'approvals.request', entityId: request.id },
  });
}

async function stepsOfRound(s: ScopedSession, request: ApprovalRequestRow): Promise<StepRow[]> {
  return s.tx
    .select()
    .from(approvalRequestSteps)
    .where(
      and(
        eq(approvalRequestSteps.orgId, s.actor.orgId),
        eq(approvalRequestSteps.requestId, request.id),
        eq(approvalRequestSteps.round, request.round),
      ),
    )
    .orderBy(asc(approvalRequestSteps.stepOrder));
}

async function assignmentsOfStep(s: ScopedSession, stepId: string): Promise<AssignmentRow[]> {
  return s.tx
    .select()
    .from(approvalAssignments)
    .where(
      and(
        eq(approvalAssignments.orgId, s.actor.orgId),
        eq(approvalAssignments.requestStepId, stepId),
      ),
    )
    .orderBy(asc(approvalAssignments.createdAt));
}

/**
 * People who may not be assigned to (or act on) the current round: maker and submitter always;
 * unless the workflow allows repeats, everyone who already approved in this round — both the
 * approver of record and the delegate who acted for them. The subject is kept apart (see
 * subjectUserIds): callers pass both, so the subject's own exclusion can be told apart.
 */
async function exclusionsFor(
  s: ScopedSession,
  request: ApprovalRequestRow,
  workflow: WorkflowRow,
): Promise<Set<string>> {
  const excluded = new Set<string>([request.makerId]);
  if (request.submittedBy) excluded.add(request.submittedBy);
  if (!workflow.allowRepeatApprover) {
    const approved = await s.tx
      .select({ approverId: approvalAssignments.approverId, actedBy: approvalAssignments.actedBy })
      .from(approvalAssignments)
      .innerJoin(
        approvalRequestSteps,
        eq(approvalRequestSteps.id, approvalAssignments.requestStepId),
      )
      .where(
        and(
          eq(approvalAssignments.orgId, s.actor.orgId),
          eq(approvalAssignments.requestId, request.id),
          eq(approvalRequestSteps.round, request.round),
          eq(approvalAssignments.status, 'approved'),
        ),
      );
    for (const row of approved) {
      excluded.add(row.approverId);
      if (row.actedBy) excluded.add(row.actedBy);
    }
  }
  return excluded;
}

type Route = 'rule' | 'fallback' | 'admin';

/**
 * Of `ids` (administrators), those the engine may route a step to on its own: they may read the
 * request (the entity's read permission or, without one, approvals.request.read) AND manage
 * approvals (approvals.request.manage), both in a scope covering it. A holder of manage could
 * already route such a step by reassigning it, so the automatic route gives nobody a power they
 * lacked; an administrator who may only read gets nothing. Administrators are reached only when a
 * separate-user rule (maker, submitter, earlier approver, subject) emptied the step.
 */
async function mayTakeOver(
  s: ScopedSession,
  request: ApprovalRequestRow,
  ids: string[],
): Promise<string[]> {
  const read =
    findApprovalEntity(request.entityType)?.readPermission ??
    approvalPermissions['approvals.request.read'];
  const manage = approvalPermissions['approvals.request.manage'];
  const row = request as unknown as Record<string, unknown>;
  const allowed: string[] = [];
  for (const userId of ids) {
    const actor = await loadActor(s.tx, { orgId: s.actor.orgId, userId });
    const theirs = new ScopedSession(s.tx, actor, getFieldCipher());
    if (
      (await theirs.allows(approvalRequestsResource, read, row)) &&
      (await theirs.allows(approvalRequestsResource, manage, row))
    ) {
      allowed.push(userId);
    }
  }
  return allowed;
}

/**
 * Resolves `rule`, removes excluded people (maker, submitter, earlier approvers), the subject and
 * anyone in `skip` (current assignees on escalation) and, if nobody is left, tries the workflow's
 * fallback role; if still nobody is left because a separate-user rule removed someone, the
 * organisation's administrators who may read the request and manage approvals (`mayTakeOver`;
 * the same people removed again), unless `adminRoute` is false.
 * Inserts the assignments and returns the assigned user ids (possibly none), the route taken,
 * whether the subject was removed and whether a separate-user rule emptied a stage.
 */
async function assignApprovers(
  s: ScopedSession,
  input: {
    request: ApprovalRequestRow;
    workflow: WorkflowRow;
    step: StepRow;
    rule: ApproverRule;
    source: 'rule' | 'escalation';
    excluded: Set<string>;
    subject: Set<string>;
    skip?: Set<string>;
    /** False when the step still has pending assignees: nobody is missing, only slow. */
    adminRoute?: boolean;
    at: Date;
  },
): Promise<{
  ids: string[];
  usedFallback: boolean;
  route: Route;
  subjectExcluded: boolean;
  separated: boolean;
}> {
  const { request, workflow, step, excluded, subject } = input;
  const skip = input.skip ?? new Set<string>();
  const context = {
    request,
    facts: decodeFacts(request.facts),
    onDate: await orgBusinessDate(s, input.at),
  };
  const isSeparated = (id: string) => excluded.has(id) || subject.has(id);
  const eligible = (ids: string[]) => ids.filter((id) => !isSeparated(id) && !skip.has(id));
  // The subject counts whether or not another rule removes them too: a request made by its own
  // subject is handled exactly as a request made about someone else.
  const hitsSubject = (ids: string[]) => ids.some((id) => subject.has(id) && !skip.has(id));
  const hitsSeparated = (ids: string[]) => ids.some((id) => isSeparated(id) && !skip.has(id));
  const tried = new Set<string>(input.rule.kind === 'role' ? [input.rule.ref] : []);
  let resolved = await resolveRule(s, input.rule, context);
  let subjectExcluded = hitsSubject(resolved);
  let ids = eligible(resolved);
  // A separate-user rule emptied a stage: it removed someone and nobody else was left.
  let separated = ids.length === 0 && hitsSeparated(resolved);
  let route: Route = 'rule';
  if (ids.length === 0 && !tried.has(workflow.fallbackRoleKey)) {
    route = 'fallback';
    tried.add(workflow.fallbackRoleKey);
    resolved = await resolveRule(s, { kind: 'role', ref: workflow.fallbackRoleKey }, context);
    subjectExcluded ||= hitsSubject(resolved);
    ids = eligible(resolved);
    separated ||= ids.length === 0 && hitsSeparated(resolved);
  }
  // Each stage above is tried only when the one before came out empty. When a separate-user rule
  // is what emptied one, the administrators are the last route; a step that is empty only because
  // nobody holds the role (a configuration gap) waits for an administrator's reassignment.
  if (
    ids.length === 0 &&
    separated &&
    input.adminRoute !== false &&
    !tried.has(ORG_ADMIN_ROLE_KEY)
  ) {
    route = 'admin';
    ids = await mayTakeOver(
      s,
      request,
      eligible(await resolveRule(s, { kind: 'role', ref: ORG_ADMIN_ROLE_KEY }, context)),
    );
  }
  if (ids.length > 0) {
    await s.tx.insert(approvalAssignments).values(
      ids.map((approverId) => ({
        orgId: s.actor.orgId,
        requestId: request.id,
        requestStepId: step.id,
        approverId,
        source:
          input.source === 'escalation'
            ? ('escalation' as const)
            : route !== 'rule'
              ? ('fallback' as const)
              : ('rule' as const),
      })),
    );
  }
  return { ids, usedFallback: route !== 'rule', route, subjectExcluded, separated };
}

/** Trail reason for a route a separate-user rule changed: the subject's, when they were removed. */
function routeReason(subjectExcluded: boolean): string {
  return subjectExcluded ? SUBJECT_EXCLUDED : SEPARATE_USER;
}

/**
 * Assigns the approvers of an active step by its rule, records a route change caused by the
 * subject rule or the administrator route and, when nobody is left, the waiting step (and, when a
 * separate-user rule left nobody, why, with a notice to the maker and submitter). Notifies the new
 * approvers.
 */
async function assignStep(
  s: ScopedSession,
  request: ApprovalRequestRow,
  workflow: WorkflowRow,
  step: StepRow,
  at: Date,
): Promise<string[]> {
  const { ids, usedFallback, route, subjectExcluded, separated } = await assignApprovers(s, {
    request,
    workflow,
    step,
    rule: { kind: step.approverKind, ref: step.approverRef },
    source: 'rule',
    excluded: await exclusionsFor(s, request, workflow),
    subject: await subjectUserIds(s, request),
    at,
  });
  if (usedFallback) {
    await s.tx
      .update(approvalRequestSteps)
      .set({ usedFallback: true })
      .where(eq(approvalRequestSteps.id, step.id));
  }
  if (ids.length === 0) {
    // Never auto-approve: the step waits for an admin to reassign (or for escalation).
    await record(s, request, {
      action: 'step_unassigned',
      at,
      stepOrder: step.stepOrder,
      metadata: {
        fallbackRoleKey: workflow.fallbackRoleKey,
        ...(separated ? { reason: NO_OTHER_APPROVER } : {}),
      },
    });
    if (separated) {
      await notifyAbout(s, approvalEvents.noOtherApprover, request, [
        request.makerId,
        request.submittedBy,
      ]);
    }
    return ids;
  }
  // A fallback reached through the maker rule alone is the workflow's configured route (marked on
  // the step); the subject rule's routes and the administrator route are recorded.
  if ((subjectExcluded && route !== 'rule') || route === 'admin') {
    await record(s, request, {
      action: 'reassign',
      at,
      stepOrder: step.stepOrder,
      system: true,
      metadata: { reason: routeReason(subjectExcluded), route, toUserIds: ids },
    });
  }
  await notifyAbout(s, approvalEvents.assigned, request, ids, { stepName: step.name });
  return ids;
}

async function activateStep(
  s: ScopedSession,
  request: ApprovalRequestRow,
  workflow: WorkflowRow,
  step: StepRow,
  at: Date,
): Promise<void> {
  const slaDueAt = step.slaHours ? new Date(at.getTime() + step.slaHours * 3_600_000) : null;
  await s.tx
    .update(approvalRequestSteps)
    .set({ status: 'active', activatedAt: at, slaDueAt, updatedAt: at })
    .where(eq(approvalRequestSteps.id, step.id));
  await s.tx
    .update(approvalRequests)
    .set({ currentStepOrder: step.stepOrder, updatedAt: at })
    .where(eq(approvalRequests.id, request.id));
  await assignStep(s, request, workflow, step, at);
}

/** Copies the workflow's steps for the request's current round, evaluating conditions. */
async function materializeRound(
  s: ScopedSession,
  request: ApprovalRequestRow,
  workflow: WorkflowRow,
  facts: ApprovalFacts,
  at: Date,
): Promise<StepRow[]> {
  const definitions = await getWorkflowSteps(s, workflow.id);
  const rows: (typeof approvalRequestSteps.$inferInsert)[] = [];
  for (const definition of definitions) {
    const applies = await stepApplies(definition.conditions, facts, {
      orgId: s.actor.orgId,
      at,
    });
    rows.push({
      orgId: s.actor.orgId,
      requestId: request.id,
      round: request.round,
      stepOrder: definition.stepOrder,
      name: definition.name,
      approverKind: definition.approverKind,
      approverRef: definition.approverRef,
      mode: definition.mode,
      status: applies ? 'waiting' : 'skipped',
      slaHours: definition.slaHours,
      escalateAfterHours: definition.escalateAfterHours,
      escalationKind: definition.escalationKind,
      escalationRef: definition.escalationRef,
    });
  }
  if (!rows.some((row) => row.status === 'waiting')) {
    // No step applies: one fallback-role step, so nothing is ever approved without a person.
    rows.push({
      orgId: s.actor.orgId,
      requestId: request.id,
      round: request.round,
      stepOrder: rows.length + 1,
      name: FALLBACK_STEP_NAME,
      approverKind: 'role',
      approverRef: workflow.fallbackRoleKey,
      mode: 'any',
      status: 'waiting',
    });
  }
  const inserted = await s.tx.insert(approvalRequestSteps).values(rows).returning();
  for (const step of inserted.filter((row) => row.status === 'skipped')) {
    await record(s, request, { action: 'step_skipped', at, stepOrder: step.stepOrder });
  }
  return inserted.sort((a, b) => a.stepOrder - b.stepOrder);
}

function trustedSession(s: ScopedSession): ScopedSession {
  return new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());
}

async function runHandler(
  s: ScopedSession,
  handler: ApprovalEntityDef['onApproved'],
  request: ApprovalRequestRow,
  comment: string | null,
) {
  if (!handler) return;
  await handler({
    session: s,
    trusted: trustedSession(s),
    request,
    facts: decodeFacts(request.facts),
    comment,
  });
}

/** Keeps facts learned at decision time, and adds the later steps that they now call for. */
async function reviseFacts(
  s: ScopedSession,
  request: ApprovalRequestRow,
  workflow: WorkflowRow,
  currentOrder: number,
  learned: ApprovalFacts,
  at: Date,
): Promise<ApprovalRequestRow> {
  const facts = { ...decodeFacts(request.facts), ...learned };
  const [updated] = await s.tx
    .update(approvalRequests)
    .set({ facts: encodeFacts(facts), updatedAt: at })
    .where(eq(approvalRequests.id, request.id))
    .returning();
  const definitions = await getWorkflowSteps(s, workflow.id);
  for (const step of await stepsOfRound(s, updated!)) {
    if (step.status !== 'skipped' || step.stepOrder <= currentOrder) continue;
    const definition = definitions.find((d) => d.stepOrder === step.stepOrder);
    const applies =
      definition && (await stepApplies(definition.conditions, facts, { orgId: s.actor.orgId, at }));
    if (!applies) continue;
    await s.tx
      .update(approvalRequestSteps)
      .set({ status: 'waiting', updatedAt: at })
      .where(eq(approvalRequestSteps.id, step.id));
  }
  return updated!;
}

async function setRequestStatus(
  s: ScopedSession,
  request: ApprovalRequestRow,
  status: ApprovalRequestRow['status'],
  at: Date,
): Promise<ApprovalRequestRow> {
  const final = status === 'approved' || status === 'rejected' || status === 'withdrawn';
  const [row] = await s.tx
    .update(approvalRequests)
    .set({
      status,
      currentStepOrder: status === 'pending' ? request.currentStepOrder : null,
      decidedAt: final ? at : null,
      updatedBy: s.actor.userId,
      updatedAt: at,
    })
    .where(eq(approvalRequests.id, request.id))
    .returning();
  return row!;
}

/** Ends every open step and pending assignment of the round (reject, send back, withdraw). */
async function closeRound(
  s: ScopedSession,
  request: ApprovalRequestRow,
  activeStepStatus: 'rejected' | 'sent_back' | 'cancelled',
  at: Date,
) {
  const steps = await stepsOfRound(s, request);
  const open = steps.filter((step) => step.status === 'active' || step.status === 'waiting');
  for (const step of open) {
    await s.tx
      .update(approvalRequestSteps)
      .set({
        status: step.status === 'active' ? activeStepStatus : 'cancelled',
        completedAt: at,
        updatedAt: at,
      })
      .where(eq(approvalRequestSteps.id, step.id));
  }
  if (open.length > 0) {
    await s.tx
      .update(approvalAssignments)
      .set({ status: 'cancelled', updatedAt: at })
      .where(
        and(
          eq(approvalAssignments.orgId, s.actor.orgId),
          inArray(
            approvalAssignments.requestStepId,
            open.map((step) => step.id),
          ),
          eq(approvalAssignments.status, 'pending'),
        ),
      );
  }
}

// ── visibility ───────────────────────────────────────────────────────────────────────────────────

/**
 * A user sees a request when they are its maker or submitter, have (had) an assignment on it or
 * acted on it, currently act for an assignee through a delegation, or hold
 * `approvals.request.read` (or the entity's read permission) in a scope that covers it.
 */
export async function canViewRequest(
  s: ScopedSession,
  request: ApprovalRequestRow,
  at: Date = new Date(),
): Promise<boolean> {
  const me = s.actor.userId;
  if (s.actor.kind === 'system') return true;
  if (!me) return false;
  if (request.makerId === me || request.submittedBy === me) return true;
  // An open request whose type hides it from its subject is not theirs to see, by any right.
  if (await hiddenFromViewer(s, request, me)) return false;
  const assignments = await s.tx
    .select({
      approverId: approvalAssignments.approverId,
      actedBy: approvalAssignments.actedBy,
      status: approvalAssignments.status,
    })
    .from(approvalAssignments)
    .where(
      and(
        eq(approvalAssignments.orgId, s.actor.orgId),
        eq(approvalAssignments.requestId, request.id),
      ),
    );
  if (assignments.some((row) => row.approverId === me || row.actedBy === me)) return true;
  const pendingFor = new Set(
    assignments.filter((row) => row.status === 'pending').map((row) => row.approverId),
  );
  if (pendingFor.size > 0) {
    const delegations = await activeDelegationsTo(s, me, await orgBusinessDate(s, at));
    if (
      delegations.some(
        (d) => pendingFor.has(d.delegatorId) && delegationCovers(d, request.entityType),
      )
    ) {
      return true;
    }
  }
  const row = request as unknown as Record<string, unknown>;
  if (
    await s.allows(approvalRequestsResource, approvalPermissions['approvals.request.read'], row)
  ) {
    return true;
  }
  const readPermission = findApprovalEntity(request.entityType)?.readPermission;
  return readPermission ? s.allows(approvalRequestsResource, readPermission, row) : false;
}

/** Loads a request the actor may see; NotFoundError otherwise (never reveals existence). */
export async function getVisibleRequest(
  s: ScopedSession,
  id: string,
  at?: Date,
): Promise<ApprovalRequestRow> {
  const [row] = await s.tx
    .select()
    .from(approvalRequests)
    .where(and(eq(approvalRequests.orgId, s.actor.orgId), eq(approvalRequests.id, id)));
  if (!row || !(await canViewRequest(s, row, at))) throw new NotFoundError();
  return row;
}

async function lockVisibleRequest(
  s: ScopedSession,
  id: string,
  at: Date,
): Promise<ApprovalRequestRow> {
  const request = await lockRequest(s, id);
  if (!(await canViewRequest(s, request, at))) throw new NotFoundError();
  return request;
}

// ── submit / resubmit ────────────────────────────────────────────────────────────────────────────

/** An entity whose requests are about a person must say who: the subject rule depends on it. */
function assertSubject(entity: ApprovalEntityDef, facts: ApprovalFacts): void {
  if (entity.subject !== 'person') return;
  if (typeof facts.subjectId !== 'string' || !facts.subjectId) {
    throw new ValidationError('errors.approvals.subjectRequired');
  }
}

export interface SubmitInput {
  entityType: string;
  entityId: string;
  /** The record's creator: never an approver of this request. */
  makerId: string;
  /** Short label for inboxes and notifications. No amounts or personal identifiers. */
  title: string;
  facts?: ApprovalFacts;
}

/**
 * Starts approval of a module record under the org's workflow in force now. The module calls it
 * after its own permission checks, in the same transaction as the record change.
 */
export async function submitForApproval(
  s: ScopedSession,
  input: SubmitInput,
  options: ActionOptions = {},
): Promise<ApprovalRequestRow> {
  const at = options.now ?? new Date();
  const entity = getApprovalEntity(input.entityType);
  const title = input.title.trim();
  if (!title || title.length > 200) throw new ValidationError('errors.approvals.title');
  assertNoSensitiveText('title', title);
  const facts = input.facts ?? {};
  assertSubject(entity, facts);

  const [open] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, input.entityType),
        eq(approvalRequests.entityId, input.entityId),
        inArray(approvalRequests.status, ['pending', 'sent_back']),
      ),
    );
  if (open) throw new ConflictError('errors.approvals.alreadyOpen');

  const workflow = await findActiveWorkflow(s, input.entityType, at);
  if (!workflow) throw new ValidationError('errors.approvals.noWorkflow');

  const str = (value: unknown) => (typeof value === 'string' && value ? value : null);
  const [request] = await s.tx
    .insert(approvalRequests)
    .values({
      orgId: s.actor.orgId,
      entityType: input.entityType,
      entityId: input.entityId,
      workflowId: workflow.id,
      status: 'pending',
      makerId: input.makerId,
      submittedBy: s.actor.userId,
      title,
      facts: encodeFacts(facts),
      legalEntityId: str(facts.legalEntityId),
      departmentId: str(facts.departmentId),
      subjectId: str(facts.subjectId),
      submittedAt: at,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  await record(s, request!, {
    action: 'submit',
    at,
    status: { before: 'draft', after: 'pending' },
    metadata: { workflowId: workflow.id, workflowVersion: workflow.version },
  });
  await materializeRound(s, request!, workflow, facts, at);
  return advance(s, request!, workflow, at);
}

/** The maker (or submitter) resubmits a request that was sent back; starts a new round. */
export async function resubmitRequest(
  s: ScopedSession,
  id: string,
  input: { facts?: ApprovalFacts; title?: string; comment?: string | null } = {},
  options: ActionOptions = {},
): Promise<ApprovalRequestRow> {
  const at = options.now ?? new Date();
  const me = requireUser(s);
  const request = await lockVisibleRequest(s, id, at);
  if (request.makerId !== me && request.submittedBy !== me) throw new AccessDeniedError();
  if (request.status !== 'sent_back') throw new ConflictError('errors.approvals.notSentBack');
  // New facts replace the old ones, but never drop the subject: kept unless new facts name one.
  const facts: ApprovalFacts = input.facts
    ? {
        ...input.facts,
        ...(request.subjectId && typeof input.facts.subjectId !== 'string'
          ? { subjectId: request.subjectId }
          : {}),
      }
    : decodeFacts(request.facts);
  assertSubject(getApprovalEntity(request.entityType), facts);
  const title = input.title?.trim() || request.title;
  assertNoSensitiveText('title', title);
  const str = (value: unknown) => (typeof value === 'string' && value ? value : null);
  const [updated] = await s.tx
    .update(approvalRequests)
    .set({
      status: 'pending',
      round: request.round + 1,
      title,
      facts: encodeFacts(facts),
      legalEntityId: str(facts.legalEntityId),
      departmentId: str(facts.departmentId),
      subjectId: str(facts.subjectId),
      updatedBy: me,
      updatedAt: at,
    })
    .where(eq(approvalRequests.id, request.id))
    .returning();
  await record(s, updated!, {
    action: 'resubmit',
    at,
    comment: input.comment ?? null,
    status: { before: 'sent_back', after: 'pending' },
  });
  await runHandler(
    s,
    getApprovalEntity(updated!.entityType).onResubmitted,
    updated!,
    input.comment ?? null,
  );
  const workflow = await loadWorkflow(s, request.workflowId);
  await materializeRound(s, updated!, workflow, facts, at);
  return advance(s, updated!, workflow, at);
}

/** Activates the next waiting step, or approves the request when none is left. */
async function advance(
  s: ScopedSession,
  request: ApprovalRequestRow,
  workflow: WorkflowRow,
  at: Date,
): Promise<ApprovalRequestRow> {
  const next = (await stepsOfRound(s, request)).find((step) => step.status === 'waiting');
  if (next) {
    await activateStep(s, request, workflow, next, at);
    return lockRequest(s, request.id);
  }
  const approved = await setRequestStatus(s, request, 'approved', at);
  await runHandler(s, getApprovalEntity(request.entityType).onApproved, approved, null);
  await notifyAbout(s, approvalEvents.approved, approved, [approved.makerId, approved.submittedBy]);
  return approved;
}

// ── decisions ────────────────────────────────────────────────────────────────────────────────────

export type Decision = 'approve' | 'reject' | 'send_back';

/**
 * Refuses the subject (or someone acting only for them). The refusal rolls the caller's
 * transaction back, so one audit row (who, which request, what was tried, the reason code) is
 * written in a transaction of its own first, as a security signal. Never hides the refusal.
 */
async function refuseSubject(
  s: ScopedSession,
  request: ApprovalRequestRow,
  attempted: string,
): Promise<never> {
  if (s.db) {
    try {
      await withScope(s.db, s.actor, (own) =>
        own.audit({
          action: 'approval.refused',
          entityType: request.entityType,
          entityId: request.entityId,
          metadata: { requestId: request.id, attempted, code: SUBJECT_CHECKER },
        }),
      );
    } catch (error) {
      console.error('[approvals] could not record a refused attempt:', (error as Error).name);
    }
  }
  throw new AccessDeniedError(SUBJECT_CHECKER);
}

export interface DecisionInput {
  comment?: string | null;
  /** Act for this approver (a delegator); by default the actor's own assignment is used first. */
  onBehalfOf?: string;
}

/**
 * The actor decides on the request's active step. Checks, in order: the request is visible and
 * pending; the actor is neither maker nor submitter; the actor holds a pending assignment on the
 * active step, directly or as the delegate (one hop) of its approver; and, unless the workflow
 * allows it, has not already approved in this round (in person or for someone else).
 */
export async function decide(
  s: ScopedSession,
  id: string,
  decision: Decision,
  input: DecisionInput = {},
  options: ActionOptions = {},
): Promise<ApprovalRequestRow> {
  const at = options.now ?? new Date();
  const me = requireUser(s);
  const comment = input.comment?.trim() || null;
  if (decision === 'send_back' && !comment) {
    throw new ValidationError('errors.approvals.commentRequired');
  }
  let request = await lockVisibleRequest(s, id, at);
  if (request.status !== 'pending') throw new ConflictError('errors.approvals.notPending');
  if (request.makerId === me || request.submittedBy === me) {
    throw new AccessDeniedError('errors.approvals.makerChecker');
  }
  // Read now, from the person's current link: holds even when an assignment is stale.
  const subject = await subjectUserIds(s, request);
  if (subject.has(me)) await refuseSubject(s, request, decision);
  const workflow = await loadWorkflow(s, request.workflowId);
  let steps = await stepsOfRound(s, request);
  const step = steps.find((row) => row.status === 'active');
  if (!step) throw new ConflictError('errors.approvals.noActiveStep');

  const assignments = await assignmentsOfStep(s, step.id);
  const pending = assignments.filter((row) => row.status === 'pending');
  const delegators = new Set(
    (await activeDelegationsTo(s, me, await orgBusinessDate(s, at)))
      .filter((d) => delegationCovers(d, request.entityType))
      .map((d) => d.delegatorId),
  );
  const reachable = pending.filter(
    (row) =>
      row.approverId !== request.makerId &&
      row.approverId !== request.submittedBy &&
      (row.approverId === me || delegators.has(row.approverId)),
  );
  // Nobody acts for the subject, through a delegation or a stale assignment.
  const mine = reachable.filter((row) => !subject.has(row.approverId));
  const chosen = input.onBehalfOf
    ? mine.find((row) => row.approverId === input.onBehalfOf)
    : (mine.find((row) => row.approverId === me) ?? mine[0]);
  if (!chosen) {
    const onlyForSubject = input.onBehalfOf
      ? subject.has(input.onBehalfOf) && reachable.some((r) => r.approverId === input.onBehalfOf)
      : reachable.length > 0;
    if (onlyForSubject) await refuseSubject(s, request, decision);
    throw new AccessDeniedError('errors.approvals.notAnApprover');
  }

  if (!workflow.allowRepeatApprover) {
    const excluded = await exclusionsFor(s, request, workflow);
    if (excluded.has(me) || excluded.has(chosen.approverId)) {
      throw new AccessDeniedError('errors.approvals.alreadyApproved');
    }
  }

  const beforeApprove = getApprovalEntity(request.entityType).beforeApprove;
  if (decision === 'approve' && beforeApprove) {
    const learned = await beforeApprove({
      session: s,
      trusted: trustedSession(s),
      request,
      facts: decodeFacts(request.facts),
      comment,
      at,
    });
    if (learned) {
      request = await reviseFacts(s, request, workflow, step.stepOrder, learned.facts, at);
      steps = await stepsOfRound(s, request);
    }
  }

  const assignmentStatus =
    decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'sent_back';
  await s.tx
    .update(approvalAssignments)
    .set({ status: assignmentStatus, actedBy: me, actedAt: at, updatedAt: at })
    .where(eq(approvalAssignments.id, chosen.id));
  const onBehalfOfId = chosen.approverId === me ? null : chosen.approverId;
  const actorName = await userName(s, me);

  if (decision === 'approve') {
    // A pending row held by the subject (made before the subject rule) never counts as owed: it
    // can never be approved. It is superseded with the others when the step completes.
    const othersPending = pending.filter(
      (row) => row.id !== chosen.id && !subject.has(row.approverId),
    );
    const subjectPending = pending.filter((row) => subject.has(row.approverId));
    const stepDone =
      step.mode === 'any' || chosen.source === 'escalation' || othersPending.length === 0;
    const hasNext = steps.some((row) => row.status === 'waiting');
    await record(s, request, {
      action: 'approve',
      at,
      stepOrder: step.stepOrder,
      onBehalfOfId,
      comment,
      ...(stepDone && !hasNext ? { status: { before: 'pending', after: 'approved' } } : {}),
    });
    if (!stepDone) return lockRequest(s, request.id);
    await s.tx
      .update(approvalRequestSteps)
      .set({ status: 'approved', completedAt: at, updatedAt: at })
      .where(eq(approvalRequestSteps.id, step.id));
    const toSupersede = [...othersPending, ...subjectPending];
    if (toSupersede.length > 0) {
      await s.tx
        .update(approvalAssignments)
        .set({ status: 'superseded', updatedAt: at })
        .where(
          inArray(
            approvalAssignments.id,
            toSupersede.map((row) => row.id),
          ),
        );
    }
    return advance(s, request, workflow, at);
  }

  const status = decision === 'reject' ? 'rejected' : 'sent_back';
  await record(s, request, {
    action: decision,
    at,
    stepOrder: step.stepOrder,
    onBehalfOfId,
    comment,
    status: { before: 'pending', after: status },
  });
  await closeRound(s, request, status, at);
  const updated = await setRequestStatus(s, request, status, at);
  const entity = getApprovalEntity(request.entityType);
  await runHandler(
    s,
    decision === 'reject' ? entity.onRejected : entity.onSentBack,
    updated,
    comment,
  );
  await notifyAbout(
    s,
    decision === 'reject' ? approvalEvents.rejected : approvalEvents.sentBack,
    updated,
    [updated.makerId, updated.submittedBy],
    { stepName: step.name, actorName },
  );
  return updated;
}

export const approveRequest = (
  s: ScopedSession,
  id: string,
  input?: DecisionInput,
  options?: ActionOptions,
) => decide(s, id, 'approve', input, options);

export const rejectRequest = (
  s: ScopedSession,
  id: string,
  input?: DecisionInput,
  options?: ActionOptions,
) => decide(s, id, 'reject', input, options);

export const sendBackRequest = (
  s: ScopedSession,
  id: string,
  input: DecisionInput & { comment: string },
  options?: ActionOptions,
) => decide(s, id, 'send_back', input, options);

/** The maker (or submitter) withdraws a pending or sent-back request. */
export async function withdrawRequest(
  s: ScopedSession,
  id: string,
  input: { comment?: string | null } = {},
  options: ActionOptions = {},
): Promise<ApprovalRequestRow> {
  const at = options.now ?? new Date();
  const me = requireUser(s);
  const request = await lockVisibleRequest(s, id, at);
  if (request.makerId !== me && request.submittedBy !== me) throw new AccessDeniedError();
  if (request.status !== 'pending' && request.status !== 'sent_back') {
    throw new ConflictError('errors.approvals.notOpen');
  }
  await record(s, request, {
    action: 'withdraw',
    at,
    comment: input.comment?.trim() || null,
    status: { before: request.status, after: 'withdrawn' },
  });
  await closeRound(s, request, 'cancelled', at);
  const updated = await setRequestStatus(s, request, 'withdrawn', at);
  await runHandler(
    s,
    getApprovalEntity(request.entityType).onWithdrawn,
    updated,
    input.comment ?? null,
  );
  return updated;
}

/**
 * Closes an open request whose matter fell away by someone else's act, not its maker's (an exit
 * request set aside for the person's own resignation, WP-54). Refused to any session but the system
 * actor's, and for any type that did not declare `systemWithdrawable`: the calling module answers
 * for the authority, and names the record that caused it. Recorded as a withdrawal by the system,
 * with the reason and the record that caused it, in the trail and the audit log. Who could read the
 * request before still can: its maker, its approvers (their assignments stay, cancelled) and the
 * holders of the reading permissions; as with any withdrawal, a delegate of a pending approver no
 * longer does.
 */
export async function withdrawRequestAsSystem(
  s: ScopedSession,
  id: string,
  input: {
    comment: string;
    causedBy: { entityType: string; entityId: string };
    /** Staff closed it by hand: the trail then says HR did, not that its maker took it back. */
    closedBy?: 'hr';
  },
  options: ActionOptions = {},
): Promise<ApprovalRequestRow> {
  if (s.actor.kind !== 'system') throw new AccessDeniedError();
  if (!input.causedBy.entityType || !input.causedBy.entityId)
    throw new Error('A system withdrawal names the record that caused it');
  const at = options.now ?? new Date();
  const request = await lockRequest(s, id);
  if (!getApprovalEntity(request.entityType).systemWithdrawable) throw new AccessDeniedError();
  if (request.status !== 'pending' && request.status !== 'sent_back') {
    throw new ConflictError('errors.approvals.notOpen');
  }
  await record(s, request, {
    action: 'withdraw',
    at,
    system: true,
    comment: input.comment,
    metadata: {
      reason: input.comment,
      causedByEntityType: input.causedBy.entityType,
      causedByEntityId: input.causedBy.entityId,
      ...(input.closedBy ? { closedBy: input.closedBy } : {}),
    },
    status: { before: request.status, after: 'withdrawn' },
  });
  await closeRound(s, request, 'cancelled', at);
  const updated = await setRequestStatus(s, request, 'withdrawn', at);
  await runHandler(s, getApprovalEntity(request.entityType).onWithdrawn, updated, input.comment);
  return updated;
}

/**
 * An admin moves a pending assignment to another person, or (without `assignmentId`) adds an
 * approver to an active step that nobody could be assigned to. Needs approvals.request.manage in
 * a scope covering the request; the new approver must pass the same maker-checker rules and, where
 * the colleague rule is registered (see delegations.ts), be a colleague on the day.
 */
export async function reassignApproval(
  s: ScopedSession,
  input: { requestId: string; assignmentId?: string; toUserId: string; comment?: string | null },
  options: ActionOptions = {},
): Promise<ApprovalRequestRow> {
  const at = options.now ?? new Date();
  const me = requireUser(s);
  const request = await lockVisibleRequest(s, input.requestId, at);
  const row = request as unknown as Record<string, unknown>;
  if (
    !(await s.allows(
      approvalRequestsResource,
      approvalPermissions['approvals.request.manage'],
      row,
    ))
  ) {
    throw new AccessDeniedError();
  }
  if (request.status !== 'pending') throw new ConflictError('errors.approvals.notPending');
  if (request.makerId === me || request.submittedBy === me) {
    throw new AccessDeniedError('errors.approvals.makerChecker');
  }
  const subject = await subjectUserIds(s, request);
  if (subject.has(me)) await refuseSubject(s, request, 'reassign');
  const workflow = await loadWorkflow(s, request.workflowId);
  const excluded = await exclusionsFor(s, request, workflow);
  if (input.toUserId === request.makerId || input.toUserId === request.submittedBy) {
    throw new AccessDeniedError('errors.approvals.makerChecker');
  }
  if (subject.has(input.toUserId)) throw new AccessDeniedError(SUBJECT_CHECKER);
  if (excluded.has(input.toUserId)) throw new AccessDeniedError('errors.approvals.alreadyApproved');
  const [target] = await s.tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        eq(users.id, input.toUserId),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
      ),
    );
  if (!target) throw new ValidationError('errors.approvals.approverNotStaff');
  // Moved to a colleague only, as with a delegation: somebody from outside (an external committee
  // member, a login with no role left, somebody who has left) gets the answer of no such login.
  if (!(await mayReceiveApprovals(s, input.toUserId, await orgBusinessDate(s, at)))) {
    throw new ValidationError('errors.approvals.approverNotStaff');
  }

  const step = (await stepsOfRound(s, request)).find((candidate) => candidate.status === 'active');
  if (!step) throw new ConflictError('errors.approvals.noActiveStep');
  const assignments = await assignmentsOfStep(s, step.id);
  if (assignments.some((a) => a.status === 'pending' && a.approverId === input.toUserId)) {
    throw new ConflictError('errors.approvals.alreadyAssigned');
  }
  let fromUserId: string | null = null;
  if (input.assignmentId) {
    const from = assignments.find((a) => a.id === input.assignmentId && a.status === 'pending');
    if (!from) throw new NotFoundError();
    fromUserId = from.approverId;
    await s.tx
      .update(approvalAssignments)
      .set({ status: 'reassigned', updatedAt: at })
      .where(eq(approvalAssignments.id, from.id));
  }
  await s.tx.insert(approvalAssignments).values({
    orgId: s.actor.orgId,
    requestId: request.id,
    requestStepId: step.id,
    approverId: input.toUserId,
    source: 'reassign',
  });
  await record(s, request, {
    action: 'reassign',
    at,
    stepOrder: step.stepOrder,
    comment: input.comment?.trim() || null,
    metadata: { fromUserId, toUserId: input.toUserId },
  });
  await notifyAbout(s, approvalEvents.assigned, request, [input.toUserId], { stepName: step.name });
  return lockRequest(s, request.id);
}

// ── escalation support (used by escalation.ts) ───────────────────────────────────────────────────

/** Sends the reminder for a step whose SLA has passed. Called once per step by the sweep. */
export async function remindStep(s: ScopedSession, step: StepRow, at: Date): Promise<void> {
  const pending = (await assignmentsOfStep(s, step.id)).filter((a) => a.status === 'pending');
  // Nobody is assigned (the step waits for a reassignment): there is no one to remind.
  if (pending.length === 0) return;
  const request = await lockRequest(s, step.requestId);
  await record(s, request, {
    action: 'remind',
    at,
    stepOrder: step.stepOrder,
    metadata: { approverIds: pending.map((a) => a.approverId) },
  });
  await notifyAbout(
    s,
    approvalEvents.reminder,
    request,
    pending.map((a) => a.approverId),
    { stepName: step.name },
  );
}

/**
 * Adds the step's escalation target (or, without one, the fallback role) as approvers. Maker,
 * submitter, subject, earlier approvers and current assignees are excluded. Administrators are
 * reached only when the step has no pending assignee; otherwise an empty escalation is recorded
 * with reason `noEligibleTarget`.
 */
export async function escalateStep(s: ScopedSession, step: StepRow, at: Date): Promise<string[]> {
  const request = await lockRequest(s, step.requestId);
  const workflow = await loadWorkflow(s, request.workflowId);
  const excluded = await exclusionsFor(s, request, workflow);
  // Current assignees are skipped (they already have it), not removed by a separate-user rule.
  const skip = new Set<string>();
  for (const assignment of await assignmentsOfStep(s, step.id)) {
    if (assignment.status === 'pending') skip.add(assignment.approverId);
  }
  const rule: ApproverRule =
    step.escalationKind && step.escalationRef
      ? { kind: step.escalationKind, ref: step.escalationRef }
      : { kind: 'role', ref: workflow.fallbackRoleKey };
  const { ids, route, subjectExcluded } = await assignApprovers(s, {
    request,
    workflow,
    step,
    rule,
    source: 'escalation',
    excluded,
    subject: await subjectUserIds(s, request),
    skip,
    // Someone is still assigned: "nobody else can approve" is false, so no administrator route.
    adminRoute: skip.size === 0,
    at,
  });
  // Escalation runs once per step (`escalated_at`), so this entry is written once.
  const reason =
    ids.length === 0 && skip.size > 0
      ? { reason: NO_ELIGIBLE_TARGET }
      : subjectExcluded || route === 'admin'
        ? { reason: routeReason(subjectExcluded), route }
        : {};
  await record(s, request, {
    action: 'escalate',
    at,
    stepOrder: step.stepOrder,
    metadata: { escalatedTo: ids, ...reason },
  });
  await notifyAbout(s, approvalEvents.escalated, request, ids, { stepName: step.name });
  return ids;
}

/**
 * Pending assignments held by the subject of their request: made before the subject rule existed,
 * or left behind when a person was linked to a login later. Read across the org (system logic).
 */
export async function staleSubjectAssignments(s: ScopedSession): Promise<AssignmentRow[]> {
  const rows = await s.tx
    .select({ assignment: approvalAssignments })
    .from(approvalAssignments)
    .innerJoin(approvalRequestSteps, eq(approvalRequestSteps.id, approvalAssignments.requestStepId))
    .innerJoin(approvalRequests, eq(approvalRequests.id, approvalAssignments.requestId))
    .where(
      and(
        eq(approvalAssignments.orgId, s.actor.orgId),
        eq(approvalAssignments.status, 'pending'),
        eq(approvalRequestSteps.status, 'active'),
        eq(approvalRequests.status, 'pending'),
        sql`not ${notSubjectOfRequest(approvalAssignments.approverId)}`,
      ),
    );
  return rows.map((row) => row.assignment);
}

/**
 * Takes the subject's pending assignments off their requests (status `reassigned`, trail
 * `reassign` by the system with reason `subjectExcluded`) and, where that leaves the active step
 * with nobody, assigns it again by its rule (fallback role, then administrators, never the
 * subject). Run by the SLA sweep; returns the number of requests re-routed.
 */
export async function rerouteSubjectAssignments(
  s: ScopedSession,
  at: Date,
): Promise<{ rerouted: number; errors: number }> {
  const requestIds = [...new Set((await staleSubjectAssignments(s)).map((a) => a.requestId))];
  const result = { rerouted: 0, errors: 0 };
  for (const requestId of requestIds) {
    // One request at a time in a savepoint: one that cannot be re-routed never blocks the others.
    try {
      const done = await s.tx.transaction((inner) =>
        rerouteOne(new ScopedSession(inner, s.actor, getFieldCipher()), requestId, at),
      );
      if (done) result.rerouted += 1;
    } catch (error) {
      result.errors += 1;
      console.error(`[approvals] re-routing request ${requestId} failed:`, (error as Error).name);
    }
  }
  return result;
}

async function rerouteOne(s: ScopedSession, requestId: string, at: Date): Promise<boolean> {
  const request = await lockRequest(s, requestId);
  if (request.status !== 'pending') return false;
  const step = (await stepsOfRound(s, request)).find((row) => row.status === 'active');
  if (!step) return false;
  const subject = await subjectUserIds(s, request);
  const assignments = await assignmentsOfStep(s, step.id);
  const pending = assignments.filter((a) => a.status === 'pending');
  const stale = pending.filter((a) => subject.has(a.approverId));
  if (stale.length === 0) return false;
  await s.tx
    .update(approvalAssignments)
    .set({ status: 'reassigned', updatedAt: at })
    .where(
      inArray(
        approvalAssignments.id,
        stale.map((a) => a.id),
      ),
    );
  await record(s, request, {
    action: 'reassign',
    at,
    stepOrder: step.stepOrder,
    system: true,
    metadata: { reason: SUBJECT_EXCLUDED, fromUserIds: stale.map((a) => a.approverId) },
  });
  if (pending.length > stale.length) return true;
  const workflow = await loadWorkflow(s, request.workflowId);
  if (assignments.some((a) => a.status === 'approved')) {
    // An "all of" step whose every other approver has approved: the subject's row was the only
    // one left, and it can never be approved, so the step is complete.
    await s.tx
      .update(approvalRequestSteps)
      .set({ status: 'approved', completedAt: at, updatedAt: at })
      .where(eq(approvalRequestSteps.id, step.id));
    await advance(s, request, workflow, at);
    return true;
  }
  await assignStep(s, request, workflow, step, at);
  return true;
}
