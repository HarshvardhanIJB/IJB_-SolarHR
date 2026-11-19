import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { users } from './auth';
import { orgs } from './org';

/*
 * Approval engine (CORE-05, WP-02). Workflows are data: a versioned definition per org and entity
 * type with ordered steps. A request pins the definition version it was submitted under and copies
 * the applicable steps, so changing a workflow never rewrites requests in flight.
 */

/** How a step's approvers are found: a role, a specific user, or a registered resolver key. */
export const approverKind = pgEnum('approval_approver_kind', ['role', 'user', 'resolver']);
/** `any`: one approval completes the step. `all`: every assigned approver must approve. */
export const approvalStepMode = pgEnum('approval_step_mode', ['any', 'all']);

export const approvalRequestStatus = pgEnum('approval_request_status', [
  'pending',
  'approved',
  'rejected',
  'sent_back',
  'withdrawn',
]);

export const approvalStepStatus = pgEnum('approval_step_status', [
  'waiting',
  'active',
  'approved',
  'rejected',
  'sent_back',
  'skipped',
  'cancelled',
]);

export const approvalAssignmentStatus = pgEnum('approval_assignment_status', [
  'pending',
  'approved',
  'rejected',
  'sent_back',
  'superseded',
  'reassigned',
  'cancelled',
]);

export const approvalAssignmentSource = pgEnum('approval_assignment_source', [
  'rule',
  'fallback',
  'escalation',
  'reassign',
]);

/**
 * One version of an org's workflow for an entity type. A new version is a new row; the previous
 * open version gets `effective_to`. Requests reference the version they were submitted under.
 */
export const approvalWorkflows = pgTable(
  'approval_workflows',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    /** Module entity type, e.g. `leave.request`. */
    entityType: text('entity_type').notNull(),
    version: integer('version').notNull(),
    name: text('name').notNull(),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
    effectiveTo: timestamp('effective_to', { withTimezone: true }),
    /** Role whose holders get a step when its approver rule resolves to nobody. Never auto-approve. */
    fallbackRoleKey: text('fallback_role_key').notNull(),
    /** When false (default) one person cannot approve the same request at two steps. */
    allowRepeatApprover: boolean('allow_repeat_approver').notNull().default(false),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('approval_workflows_version_uq').on(t.orgId, t.entityType, t.version),
    index('approval_workflows_lookup_idx').on(t.orgId, t.entityType, t.effectiveFrom),
    check(
      'approval_workflows_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * Ordered steps of a workflow version. `conditions` (all must hold) compare request facts with
 * values stored here; `approver_ref` is a role key, user id or resolver key depending on the kind.
 */
export const approvalWorkflowSteps = pgTable(
  'approval_workflow_steps',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => approvalWorkflows.id, { onDelete: 'cascade' }),
    stepOrder: integer('step_order').notNull(),
    name: text('name').notNull(),
    approverKind: approverKind('approver_kind').notNull(),
    approverRef: text('approver_ref').notNull(),
    mode: approvalStepMode('mode').notNull().default('any'),
    conditions: jsonb('conditions')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Hours after activation before a reminder; null means no SLA (no reminder, no escalation). */
    slaHours: integer('sla_hours'),
    /** Further hours after the reminder before escalating. Null: escalate on the next sweep. */
    escalateAfterHours: integer('escalate_after_hours'),
    escalationKind: approverKind('escalation_kind'),
    escalationRef: text('escalation_ref'),
    ...timestamps(),
  },
  (t) => [
    unique('approval_workflow_steps_order_uq').on(t.workflowId, t.stepOrder),
    check(
      'approval_workflow_steps_escalation_ck',
      sql`(${t.escalationKind} is null) = (${t.escalationRef} is null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * One approval request for one module record. `facts` holds the values conditions are evaluated
 * on (bigint values encoded as `{"$bigint":"…"}`); entity, department and subject are copied into
 * columns so the scope helper can place the request.
 */
export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => approvalWorkflows.id),
    status: approvalRequestStatus('status').notNull().default('pending'),
    /** The record's creator. Never an approver of this request. */
    makerId: uuid('maker_id')
      .notNull()
      .references(() => users.id),
    /** Who pressed submit (usually the maker). Also never an approver. */
    submittedBy: uuid('submitted_by').references(() => users.id),
    /** Short, non-sensitive label for inboxes and notifications. */
    title: text('title').notNull(),
    facts: jsonb('facts')
      .notNull()
      .default(sql`'{}'::jsonb`),
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    subjectId: uuid('subject_id'),
    /** Increments when the maker resubmits after a send-back. */
    round: integer('round').notNull().default(1),
    currentStepOrder: integer('current_step_order'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('approval_requests_entity_idx').on(t.orgId, t.entityType, t.entityId),
    index('approval_requests_maker_idx').on(t.orgId, t.makerId, t.status),
    /** At most one open request per record. */
    uniqueIndex('approval_requests_open_uq')
      .on(t.orgId, t.entityType, t.entityId)
      .where(sql`${t.status} in ('pending', 'sent_back')`),
    orgIsolation(t.orgId),
  ],
);

/** The steps of one request round, copied from the definition at submit (rule snapshot included). */
export const approvalRequestSteps = pgTable(
  'approval_request_steps',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    requestId: uuid('request_id')
      .notNull()
      .references(() => approvalRequests.id, { onDelete: 'cascade' }),
    round: integer('round').notNull(),
    stepOrder: integer('step_order').notNull(),
    name: text('name').notNull(),
    approverKind: approverKind('approver_kind').notNull(),
    approverRef: text('approver_ref').notNull(),
    mode: approvalStepMode('mode').notNull(),
    status: approvalStepStatus('status').notNull().default('waiting'),
    slaHours: integer('sla_hours'),
    escalateAfterHours: integer('escalate_after_hours'),
    escalationKind: approverKind('escalation_kind'),
    escalationRef: text('escalation_ref'),
    /** True when the rule resolved to nobody and the fallback role was used (or was empty too). */
    usedFallback: boolean('used_fallback').notNull().default(false),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    slaDueAt: timestamp('sla_due_at', { withTimezone: true }),
    remindedAt: timestamp('reminded_at', { withTimezone: true }),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('approval_request_steps_order_uq').on(t.requestId, t.round, t.stepOrder),
    index('approval_request_steps_sla_idx')
      .on(t.slaDueAt)
      .where(sql`${t.status} = 'active' and ${t.escalatedAt} is null`),
    orgIsolation(t.orgId),
  ],
);

/** A person who must (all) or may (any) act on an active step. */
export const approvalAssignments = pgTable(
  'approval_assignments',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    requestId: uuid('request_id')
      .notNull()
      .references(() => approvalRequests.id, { onDelete: 'cascade' }),
    requestStepId: uuid('request_step_id')
      .notNull()
      .references(() => approvalRequestSteps.id, { onDelete: 'cascade' }),
    approverId: uuid('approver_id')
      .notNull()
      .references(() => users.id),
    source: approvalAssignmentSource('source').notNull(),
    status: approvalAssignmentStatus('status').notNull().default('pending'),
    /** The person who actually acted: the approver, or a delegate acting on their behalf. */
    actedBy: uuid('acted_by').references(() => users.id),
    actedAt: timestamp('acted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('approval_assignments_inbox_idx').on(t.orgId, t.approverId, t.status),
    index('approval_assignments_step_idx').on(t.requestStepId),
    orgIsolation(t.orgId),
  ],
);

export const approvalActionKind = pgEnum('approval_action_kind', [
  'submit',
  'resubmit',
  'approve',
  'reject',
  'send_back',
  'withdraw',
  'reassign',
  'remind',
  'escalate',
  'step_skipped',
  'step_unassigned',
]);

/**
 * Append-only approval trail of a request, read in `seq` order by record pages. `actor_id` is
 * null for the system (reminders, escalations); `on_behalf_of_id` is set when a delegate acted.
 */
export const approvalActions = pgTable(
  'approval_actions',
  {
    id: id(),
    seq: bigint('seq', { mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    requestId: uuid('request_id')
      .notNull()
      .references(() => approvalRequests.id),
    round: integer('round').notNull(),
    stepOrder: integer('step_order'),
    action: approvalActionKind('action').notNull(),
    actorId: uuid('actor_id'),
    onBehalfOfId: uuid('on_behalf_of_id'),
    comment: text('comment'),
    metadata: jsonb('metadata'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('approval_actions_request_idx').on(t.requestId, t.seq), orgIsolation(t.orgId)],
);

/**
 * A user hands their approvals to another user for a date range (org business dates, inclusive),
 * optionally only for some entity types. Only one hop: a delegate cannot pass it on.
 */
export const approvalDelegations = pgTable(
  'approval_delegations',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    delegatorId: uuid('delegator_id')
      .notNull()
      .references(() => users.id),
    delegateId: uuid('delegate_id')
      .notNull()
      .references(() => users.id),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on').notNull(),
    /** Null: every entity type. */
    entityTypes: text('entity_types').array(),
    reason: text('reason'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('approval_delegations_delegate_idx').on(t.orgId, t.delegateId),
    index('approval_delegations_delegator_idx').on(t.orgId, t.delegatorId),
    check('approval_delegations_dates_ck', sql`${t.endsOn} >= ${t.startsOn}`),
    check('approval_delegations_self_ck', sql`${t.delegatorId} <> ${t.delegateId}`),
    orgIsolation(t.orgId),
  ],
);
