import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';

/*
 * Automation (CORE-13): a rule is one trigger, optional conditions and one or more actions. What a
 * rule does lives in its versions, which never change once saved (a guard in the migration). The
 * run log has one row per (rule, occurrence), which is what makes an event delivered twice run once.
 */

export const AUTOMATION_VERSION_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'sent_back',
  'withdrawn',
  'superseded',
] as const;
/**
 * `nothing`: every action was skipped. `dropped`: the hourly cap held it on its last day.
 * `missed`: the rule was not checked while its time passed.
 */
export const AUTOMATION_RUN_STATUSES = [
  'done',
  'partial',
  'failed',
  'nothing',
  'dropped',
  'missed',
] as const;
export const AUTOMATION_OUTCOMES = ['done', 'skipped', 'failed'] as const;
export const AUTOMATION_TASK_STATUSES = ['open', 'done'] as const;
export const AUTOMATION_DELIVERY_STATUSES = [
  'queued',
  'sending',
  'delivered',
  'failed',
  'not_sent',
] as const;

const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

export const automationRules = pgTable(
  'automation_rules',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    /** When it was last switched on: earlier events are never replayed. */
    enabledAt: timestamp('enabled_at', { withTimezone: true }),
    /** The author of the version that runs: the rule reads and acts with this login's reach. */
    ownerUserId: uuid('owner_user_id').notNull(),
    /** The version that runs. Null until one is approved. */
    activeVersionId: uuid('active_version_id'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    /** Why the last check did not finish, as an error code. Cleared by the next good check. */
    lastErrorCode: text('last_error_code'),
    lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
    /** When the hourly cap first held runs back, and how many wait now. Cleared at none. */
    cappedAt: timestamp('capped_at', { withTimezone: true }),
    heldCount: integer('held_count').notNull().default(0),
    /** What went wrong with the runs themselves: an action failed, told nobody, or a webhook. */
    troubleCode: text('trouble_code'),
    troubleAt: timestamp('trouble_at', { withTimezone: true }),
    /** Messages given up on since the webhook mark was made. */
    troubleCount: integer('trouble_count').notNull().default(0),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('automation_rules_org_idx').on(t.orgId, t.enabled), orgIsolation(t.orgId)],
);

export const automationRuleVersions = pgTable(
  'automation_rule_versions',
  {
    id: id(),
    orgId: orgRef(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => automationRules.id),
    version: integer('version').notNull(),
    /** Trigger, conditions, actions and hourly cap, as checked when saved. */
    definition: jsonb('definition').notNull().$type<Record<string, unknown>>(),
    needsApproval: boolean('needs_approval').notNull(),
    status: text('status').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('automation_rule_versions_no_uq').on(t.ruleId, t.version),
    check(
      'automation_rule_versions_status_ck',
      sql`${t.status} in (${sql.raw(list(AUTOMATION_VERSION_STATUSES))})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One firing of a rule. Ids only: names are read again, under the viewer's scope, when shown. */
export const automationRuns = pgTable(
  'automation_runs',
  {
    id: id(),
    orgId: orgRef(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => automationRules.id),
    versionId: uuid('version_id')
      .notNull()
      .references(() => automationRuleVersions.id),
    /** What happened, once: the same key never runs twice for a rule. */
    occurrenceKey: text('occurrence_key').notNull(),
    triggerKey: text('trigger_key').notNull(),
    personId: uuid('person_id'),
    recordType: text('record_type'),
    recordId: uuid('record_id'),
    status: text('status').notNull().default('done'),
    /**
     * For a `missed` line: the period and, for a schedule, how many runs. For a firing: the further
     * permissions somebody needs to be shown who it was about. No names.
     */
    detail: jsonb('detail').$type<{
      from?: string;
      to?: string;
      count?: number;
      needs?: string[];
    }>(),
    ranAt: timestamp('ran_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex('automation_runs_occurrence_uq').on(t.ruleId, t.occurrenceKey),
    index('automation_runs_rule_idx').on(t.ruleId, t.ranAt),
    check(
      'automation_runs_status_ck',
      sql`${t.status} in (${sql.raw(list(AUTOMATION_RUN_STATUSES))})`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const automationRunActions = pgTable(
  'automation_run_actions',
  {
    id: id(),
    orgId: orgRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => automationRuns.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    kind: text('kind').notNull(),
    outcome: text('outcome').notNull(),
    /** Why it was skipped or failed: a code, never a value. */
    reasonCode: text('reason_code'),
    recipientUserId: uuid('recipient_user_id'),
    /** The message a webhook action queued, so history can say what became of it. */
    deliveryId: uuid('delivery_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('automation_run_actions_run_idx').on(t.runId, t.position),
    check(
      'automation_run_actions_outcome_ck',
      sql`${t.outcome} in (${sql.raw(list(AUTOMATION_OUTCOMES))})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A task or checklist a rule made for one person. Seen by that person and the rule's owner only. */
export const automationTasks = pgTable(
  'automation_tasks',
  {
    id: id(),
    orgId: orgRef(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => automationRules.id),
    runId: uuid('run_id')
      .notNull()
      .references(() => automationRuns.id, { onDelete: 'cascade' }),
    assigneeUserId: uuid('assignee_user_id').notNull(),
    title: text('title').notNull(),
    /** `[{ text, done }]`: empty for a single task. */
    items: jsonb('items')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<{ text: string; done: boolean }[]>(),
    dueDate: date('due_date').notNull(),
    status: text('status').notNull().default('open'),
    doneAt: timestamp('done_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('automation_tasks_assignee_idx').on(t.orgId, t.assigneeUserId, t.status),
    index('automation_tasks_rule_idx').on(t.ruleId),
    check(
      'automation_tasks_status_ck',
      sql`${t.status} in (${sql.raw(list(AUTOMATION_TASK_STATUSES))})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** An outbound webhook address. The address never changes: a new one is a new row. */
export const automationWebhookEndpoints = pgTable(
  'automation_webhook_endpoints',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    url: text('url').notNull(),
    /** The signing secret, sealed with the field cipher; shown once, when made. */
    secretEnc: text('secret_enc').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('automation_webhook_endpoints_org_idx').on(t.orgId), orgIsolation(t.orgId)],
);

export const automationWebhookDeliveries = pgTable(
  'automation_webhook_deliveries',
  {
    id: id(),
    orgId: orgRef(),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => automationWebhookEndpoints.id),
    /** Null for a test sent by hand. */
    runId: uuid('run_id').references(() => automationRuns.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    /** Ids, the event name and only the personal fields the rule's author ticked. */
    payload: jsonb('payload').notNull().$type<Record<string, unknown>>(),
    status: text('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull(),
    responseStatus: integer('response_status'),
    lastError: text('last_error'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('automation_webhook_deliveries_due_idx').on(t.status, t.nextAttemptAt),
    index('automation_webhook_deliveries_endpoint_idx').on(t.endpointId, t.createdAt),
    check(
      'automation_webhook_deliveries_status_ck',
      sql`${t.status} in (${sql.raw(list(AUTOMATION_DELIVERY_STATUSES))})`,
    ),
    orgIsolation(t.orgId),
  ],
);
