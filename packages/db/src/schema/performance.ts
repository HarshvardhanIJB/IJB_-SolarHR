import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { departments, legalEntities, orgs } from './org';
import { grades, people } from './org-structure';

/*
 * Goals, reviews and feedback (WP-50). Goals align company → department → individual and are
 * checked in on (check-ins are append-only). A review cycle takes a population of people (fixed
 * when it opens), a template per grade (data), and runs self, peer and manager input, calibration
 * and one audited release. What a person may read of a review depends on the stage and on who they
 * are: that is enforced by the services and proved by tests; the tables keep the facts and the
 * guards in the migration keep the history (check-ins, calibrations, amendments: append-only; a
 * released review's inputs: frozen).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = (name = 'person_id') =>
  uuid(name)
    .notNull()
    .references(() => people.id);

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const GOAL_LEVELS = ['company', 'department', 'individual'] as const;
export const GOAL_STATUSES = ['active', 'achieved', 'dropped'] as const;
export const GOAL_UNITS = ['percent', 'count', 'amount'] as const;
export const GOAL_CONFIDENCE = ['on_track', 'at_risk', 'off_track'] as const;
export const GOAL_CHANGE_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'sent_back',
  'withdrawn',
] as const;
export const CYCLE_STATUSES = ['draft', 'open', 'calibration', 'released', 'closed'] as const;
export const REVIEW_INPUT_KINDS = ['self', 'manager', 'peer'] as const;
export const REVIEW_INPUT_STATUSES = ['draft', 'submitted'] as const;
export const REVIEW_STATES = ['active', 'excluded'] as const;
export const REVIEW_INCLUSIONS = ['population', 'added'] as const;
export const PEER_STATUSES = ['nominated', 'approved', 'declined'] as const;
export const FEEDBACK_KINDS = ['praise', 'suggestion'] as const;
export const NOTE_KINDS = ['shared', 'private'] as const;

/** A review cycle: its dates, its population filter and where it stands. */
export const performanceCycles = pgTable(
  'performance_cycles',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    status: text('status').notNull().default('draft'),
    /** The review period the cycle looks back on. */
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    /**
     * Who is in: people whose seat on the cut-off date sits in these departments, grades and legal
     * entities (an empty list does not filter). Fixed when the cycle opens.
     */
    populationFilter: jsonb('population_filter')
      .$type<{ departmentIds: string[]; gradeIds: string[]; legalEntityIds: string[] }>()
      .notNull()
      .default(sql`'{"departmentIds":[],"gradeIds":[],"legalEntityIds":[]}'::jsonb`),
    /** The date the population and each person's manager are read as of. */
    cutoffDate: date('cutoff_date').notNull(),
    /** From this date a goal of the cycle changes only with the manager's agreement. */
    goalLockDate: date('goal_lock_date').notNull(),
    selfDueOn: date('self_due_on').notNull(),
    peerDueOn: date('peer_due_on').notNull(),
    managerDueOn: date('manager_due_on').notNull(),
    calibrationDueOn: date('calibration_due_on').notNull(),
    plannedReleaseOn: date('planned_release_on').notNull(),
    /** Reminders go out this many days before a stage is due. */
    reminderDays: integer('reminder_days').notNull().default(3),
    /** Reminder keys already sent (`stage:date`), so a sweep never sends one twice. */
    remindersSent: jsonb('reminders_sent')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    openedBy: uuid('opened_by'),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releasedBy: uuid('released_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('performance_cycles_name_uq').on(t.orgId, t.name),
    check('performance_cycles_status_ck', sql`${t.status} in (${list(CYCLE_STATUSES)})`),
    check('performance_cycles_period_ck', sql`${t.periodEnd} >= ${t.periodStart}`),
    check(
      'performance_cycles_stages_ck',
      sql`${t.selfDueOn} <= ${t.peerDueOn} and ${t.peerDueOn} <= ${t.managerDueOn} and ${t.managerDueOn} <= ${t.calibrationDueOn} and ${t.calibrationDueOn} <= ${t.plannedReleaseOn}`,
    ),
    check('performance_cycles_reminder_ck', sql`${t.reminderDays} between 0 and 30`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A review template for a cycle: questions, the rating scale and whether peers are named. One per
 * grade group; the one with no grades is the default. Frozen once the cycle opens (migration guard).
 */
export const performanceTemplates = pgTable(
  'performance_templates',
  {
    id: id(),
    orgId: orgRef(),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => performanceCycles.id),
    name: text('name').notNull(),
    /** Grade ids this template is for; empty = every grade no other template names. */
    gradeIds: jsonb('grade_ids')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** [{ key, section: self|manager|peer, prompt, kind: text|rating, required }]. */
    questions: jsonb('questions')
      .$type<
        {
          key: string;
          section: 'self' | 'manager' | 'peer';
          prompt: string;
          kind: 'text' | 'rating';
          required: boolean;
        }[]
      >()
      .notNull(),
    /** [{ value, label, description }], values ascending, at least two. */
    ratingScale: jsonb('rating_scale')
      .$type<{ value: number; label: string; description: string }[]>()
      .notNull(),
    /** Whether the person is told which peer wrote what once the cycle is released. */
    peersNamed: boolean('peers_named').notNull().default(false),
    /**
     * With anonymous peers, the person reads their answers only when at least this many peers have
     * answered (counted answered, not nominated); fewer would point at one colleague.
     */
    anonymousMin: integer('anonymous_min').notNull().default(3),
    peersMin: integer('peers_min').notNull().default(2),
    peersMax: integer('peers_max').notNull().default(5),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('performance_templates_name_uq').on(t.cycleId, t.name),
    index('performance_templates_cycle_idx').on(t.cycleId),
    check('performance_templates_anonymous_ck', sql`${t.anonymousMin} between 2 and 10`),
    check(
      'performance_templates_peers_ck',
      sql`${t.peersMin} >= 0 and ${t.peersMax} >= ${t.peersMin}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One person's review in a cycle, with where they stood on the cut-off date. */
export const performanceReviews = pgTable(
  'performance_reviews',
  {
    id: id(),
    orgId: orgRef(),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => performanceCycles.id),
    personId: personRef(),
    templateId: uuid('template_id')
      .notNull()
      .references(() => performanceTemplates.id),
    /** The manager on the cut-off date: the review goes to them even if the line changes later. */
    managerPersonId: uuid('manager_person_id').references(() => people.id),
    departmentId: uuid('department_id').references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    gradeId: uuid('grade_id').references(() => grades.id),
    /** population (in when the cycle opened) or added (a joiner HR added later, with a reason). */
    inclusion: text('inclusion').notNull().default('population'),
    inclusionReason: text('inclusion_reason'),
    state: text('state').notNull().default('active'),
    excludedReason: text('excluded_reason'),
    selfSubmittedAt: timestamp('self_submitted_at', { withTimezone: true }),
    managerSubmittedAt: timestamp('manager_submitted_at', { withTimezone: true }),
    /** The manager's rating (a value of the template's scale), hidden from the person until release. */
    managerRating: integer('manager_rating'),
    /** The rating after calibration (null while it stays the manager's). */
    calibratedRating: integer('calibrated_rating'),
    /** Frozen at release: calibrated, else the manager's. */
    finalRating: integer('final_rating'),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgementNote: text('acknowledgement_note'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('performance_reviews_person_uq').on(t.cycleId, t.personId),
    index('performance_reviews_person_idx').on(t.orgId, t.personId),
    index('performance_reviews_manager_idx').on(t.cycleId, t.managerPersonId),
    check('performance_reviews_state_ck', sql`${t.state} in (${list(REVIEW_STATES)})`),
    check('performance_reviews_inclusion_ck', sql`${t.inclusion} in (${list(REVIEW_INCLUSIONS)})`),
    check(
      'performance_reviews_added_reason_ck',
      sql`${t.inclusion} <> 'added' or ${t.inclusionReason} is not null`,
    ),
    check(
      'performance_reviews_excluded_reason_ck',
      sql`${t.state} <> 'excluded' or ${t.excludedReason} is not null`,
    ),
    check(
      'performance_reviews_not_own_manager_ck',
      sql`${t.managerPersonId} is distinct from ${t.personId}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Self, manager and peer input to a review. Frozen once submitted. */
export const performanceReviewInputs = pgTable(
  'performance_review_inputs',
  {
    id: id(),
    orgId: orgRef(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => performanceReviews.id),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => performanceCycles.id),
    subjectPersonId: personRef('subject_person_id'),
    kind: text('kind').notNull(),
    authorPersonId: personRef('author_person_id'),
    answers: jsonb('answers')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    rating: integer('rating'),
    status: text('status').notNull().default('draft'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('performance_review_inputs_uq').on(t.reviewId, t.kind, t.authorPersonId),
    index('performance_review_inputs_review_idx').on(t.reviewId),
    // A review has one manager input.
    uniqueIndex('performance_review_inputs_manager_uq')
      .on(t.reviewId)
      .where(sql`${t.kind} = 'manager'`),
    index('performance_review_inputs_author_idx').on(t.orgId, t.authorPersonId),
    check('performance_review_inputs_kind_ck', sql`${t.kind} in (${list(REVIEW_INPUT_KINDS)})`),
    check(
      'performance_review_inputs_status_ck',
      sql`${t.status} in (${list(REVIEW_INPUT_STATUSES)})`,
    ),
    check(
      'performance_review_inputs_author_ck',
      sql`(${t.kind} = 'self' and ${t.authorPersonId} = ${t.subjectPersonId}) or (${t.kind} <> 'self' and ${t.authorPersonId} <> ${t.subjectPersonId})`,
    ),
    check(
      'performance_review_inputs_submitted_ck',
      sql`${t.status} <> 'submitted' or ${t.submittedAt} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Peers the person nominates and the manager approves. Nobody reviews themselves. */
export const performancePeerNominations = pgTable(
  'performance_peer_nominations',
  {
    id: id(),
    orgId: orgRef(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => performanceReviews.id),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => performanceCycles.id),
    subjectPersonId: personRef('subject_person_id'),
    peerPersonId: personRef('peer_person_id'),
    nominatedBy: uuid('nominated_by'),
    status: text('status').notNull().default('nominated'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    reason: text('reason'),
    ...timestamps(),
  },
  (t) => [
    unique('performance_peer_nominations_uq').on(t.reviewId, t.peerPersonId),
    index('performance_peer_nominations_peer_idx').on(t.orgId, t.peerPersonId),
    check('performance_peer_nominations_status_ck', sql`${t.status} in (${list(PEER_STATUSES)})`),
    check('performance_peer_nominations_self_ck', sql`${t.peerPersonId} <> ${t.subjectPersonId}`),
    orgIsolation(t.orgId),
  ],
);

/** Every change of a rating in calibration: append-only, with the reason. */
export const performanceCalibrations = pgTable(
  'performance_calibrations',
  {
    id: id(),
    orgId: orgRef(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => performanceReviews.id),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => performanceCycles.id),
    subjectPersonId: personRef('subject_person_id'),
    fromRating: integer('from_rating'),
    toRating: integer('to_rating').notNull(),
    reason: text('reason').notNull(),
    byUserId: uuid('by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('performance_calibrations_review_idx').on(t.reviewId),
    check('performance_calibrations_reason_ck', sql`char_length(btrim(${t.reason})) >= 5`),
    orgIsolation(t.orgId),
  ],
);

/** A released review is never edited; it is amended, with before, after and a reason. Append-only. */
export const performanceAmendments = pgTable(
  'performance_amendments',
  {
    id: id(),
    orgId: orgRef(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => performanceReviews.id),
    subjectPersonId: personRef('subject_person_id'),
    field: text('field').notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    reason: text('reason').notNull(),
    byUserId: uuid('by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('performance_amendments_review_idx').on(t.reviewId),
    check('performance_amendments_reason_ck', sql`char_length(btrim(${t.reason})) >= 5`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A goal. company → department → individual: `parentGoalId` is what it aligns to. A goal has a
 * measure (start, target, unit), a weight, a due date and an owner. Progress is derived from the
 * latest check-in and kept here for lists.
 */
export const performanceGoals = pgTable(
  'performance_goals',
  {
    id: id(),
    orgId: orgRef(),
    level: text('level').notNull(),
    parentGoalId: uuid('parent_goal_id').references((): AnyPgColumn => performanceGoals.id),
    cycleId: uuid('cycle_id').references(() => performanceCycles.id),
    title: text('title').notNull(),
    description: text('description'),
    ownerPersonId: uuid('owner_person_id').references(() => people.id),
    departmentId: uuid('department_id').references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    unit: text('unit').notNull().default('percent'),
    /** Whole units; for `amount` goals paise. */
    startValue: bigint('start_value', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    targetValue: bigint('target_value', { mode: 'bigint' }).notNull(),
    currentValue: bigint('current_value', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    /** Whole percent of the weight among the owner's goals (1..100). */
    weight: integer('weight').notNull().default(10),
    dueDate: date('due_date').notNull(),
    status: text('status').notNull().default('active'),
    progressPct: integer('progress_pct').notNull().default(0),
    confidence: text('confidence'),
    lastCheckinOn: date('last_checkin_on'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('performance_goals_owner_idx').on(t.orgId, t.ownerPersonId),
    index('performance_goals_parent_idx').on(t.parentGoalId),
    index('performance_goals_department_idx').on(t.orgId, t.departmentId),
    check('performance_goals_level_ck', sql`${t.level} in (${list(GOAL_LEVELS)})`),
    check('performance_goals_status_ck', sql`${t.status} in (${list(GOAL_STATUSES)})`),
    check('performance_goals_unit_ck', sql`${t.unit} in (${list(GOAL_UNITS)})`),
    check('performance_goals_weight_ck', sql`${t.weight} between 1 and 100`),
    check('performance_goals_progress_ck', sql`${t.progressPct} between 0 and 100`),
    check('performance_goals_target_ck', sql`${t.targetValue} <> ${t.startValue}`),
    check(
      'performance_goals_confidence_ck',
      sql`${t.confidence} is null or ${t.confidence} in (${list(GOAL_CONFIDENCE)})`,
    ),
    check(
      'performance_goals_owner_ck',
      sql`${t.level} <> 'individual' or ${t.ownerPersonId} is not null`,
    ),
    check(
      'performance_goals_department_ck',
      sql`${t.level} <> 'department' or ${t.departmentId} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Progress check-ins: append-only. */
export const performanceGoalCheckins = pgTable(
  'performance_goal_checkins',
  {
    id: id(),
    orgId: orgRef(),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => performanceGoals.id),
    value: bigint('value', { mode: 'bigint' }).notNull(),
    progressPct: integer('progress_pct').notNull(),
    confidence: text('confidence').notNull().default('on_track'),
    note: text('note'),
    checkedOn: date('checked_on').notNull(),
    authorUserId: uuid('author_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('performance_goal_checkins_goal_idx').on(t.goalId, t.checkedOn),
    check('performance_goal_checkins_progress_ck', sql`${t.progressPct} between 0 and 100`),
    check(
      'performance_goal_checkins_confidence_ck',
      sql`${t.confidence} in (${list(GOAL_CONFIDENCE)})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * A change to a goal after its cycle's lock date. It is an approval request (the manager agrees),
 * and applies only when approved; `before` and `patch` are the trail.
 */
export const performanceGoalChanges = pgTable(
  'performance_goal_changes',
  {
    id: id(),
    orgId: orgRef(),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => performanceGoals.id),
    /** The person the goal belongs to (null for a company or department goal): who the manager is. */
    subjectPersonId: uuid('subject_person_id').references(() => people.id),
    patch: jsonb('patch').$type<Record<string, string | number | null>>().notNull(),
    before: jsonb('before').$type<Record<string, string | number | null>>().notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    requestedBy: uuid('requested_by').notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionComment: text('decision_comment'),
    ...timestamps(),
  },
  (t) => [
    index('performance_goal_changes_goal_idx').on(t.goalId),
    check(
      'performance_goal_changes_status_ck',
      sql`${t.status} in (${list(GOAL_CHANGE_STATUSES)})`,
    ),
    check('performance_goal_changes_reason_ck', sql`char_length(btrim(${t.reason})) >= 5`),
    orgIsolation(t.orgId),
  ],
);

/** Feedback one person gives another during the year. Append-only. */
export const performanceFeedback = pgTable(
  'performance_feedback',
  {
    id: id(),
    orgId: orgRef(),
    fromPersonId: personRef('from_person_id'),
    toPersonId: personRef('to_person_id'),
    kind: text('kind').notNull(),
    body: text('body').notNull(),
    /** The giver lets the receiver's manager read it too. */
    shareWithManager: boolean('share_with_manager').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('performance_feedback_to_idx').on(t.orgId, t.toPersonId, t.createdAt),
    index('performance_feedback_from_idx').on(t.orgId, t.fromPersonId, t.createdAt),
    check('performance_feedback_kind_ck', sql`${t.kind} in (${list(FEEDBACK_KINDS)})`),
    check('performance_feedback_self_ck', sql`${t.fromPersonId} <> ${t.toPersonId}`),
    check('performance_feedback_body_ck', sql`char_length(btrim(${t.body})) >= 3`),
    orgIsolation(t.orgId),
  ],
);

/** A 1:1 between a manager and a report. */
export const performanceOneOnOnes = pgTable(
  'performance_one_on_ones',
  {
    id: id(),
    orgId: orgRef(),
    managerPersonId: personRef('manager_person_id'),
    reportPersonId: personRef('report_person_id'),
    heldOn: date('held_on').notNull(),
    topic: text('topic'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('performance_one_on_ones_report_idx').on(t.orgId, t.reportPersonId, t.heldOn),
    index('performance_one_on_ones_manager_idx').on(t.orgId, t.managerPersonId, t.heldOn),
    check('performance_one_on_ones_people_ck', sql`${t.managerPersonId} <> ${t.reportPersonId}`),
    orgIsolation(t.orgId),
  ],
);

/** Notes of a 1:1: shared (both people) or private (only the author). Append-only. */
export const performanceOneOnOneNotes = pgTable(
  'performance_one_on_one_notes',
  {
    id: id(),
    orgId: orgRef(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => performanceOneOnOnes.id),
    authorUserId: uuid('author_user_id').notNull(),
    authorPersonId: personRef('author_person_id'),
    kind: text('kind').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('performance_one_on_one_notes_meeting_idx').on(t.meetingId),
    check('performance_one_on_one_notes_kind_ck', sql`${t.kind} in (${list(NOTE_KINDS)})`),
    check('performance_one_on_one_notes_body_ck', sql`char_length(btrim(${t.body})) >= 1`),
    orgIsolation(t.orgId),
  ],
);

export type PerformanceCycleRow = typeof performanceCycles.$inferSelect;
export type PerformanceTemplateRow = typeof performanceTemplates.$inferSelect;
export type PerformanceReviewRow = typeof performanceReviews.$inferSelect;
export type PerformanceReviewInputRow = typeof performanceReviewInputs.$inferSelect;
export type PerformancePeerNominationRow = typeof performancePeerNominations.$inferSelect;
export type PerformanceGoalRow = typeof performanceGoals.$inferSelect;
export type PerformanceGoalCheckinRow = typeof performanceGoalCheckins.$inferSelect;
export type PerformanceGoalChangeRow = typeof performanceGoalChanges.$inferSelect;
export type PerformanceFeedbackRow = typeof performanceFeedback.$inferSelect;
export type PerformanceOneOnOneRow = typeof performanceOneOnOnes.$inferSelect;
export type PerformanceOneOnOneNoteRow = typeof performanceOneOnOneNotes.$inferSelect;
