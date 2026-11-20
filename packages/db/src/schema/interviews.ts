import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { documentConsents, documents } from './documents';
import { departments, legalEntities, orgs } from './org';
import { designations, grades } from './org-structure';
import { candidates, rejectionReasons } from './pipeline';
import { applications, jobOpenings } from './recruitment';
import { users } from './auth';

/*
 * Interviews, scorecards, decisions, screening, assessments, references and background checks
 * (WP-15). Rounds, scorecard templates, screening questions and the number of references needed
 * are data. An interview carries its own copy of the scorecard it uses, so editing a template later
 * never changes feedback already given. A submitted scorecard cannot be edited (guard in the
 * migration); it is amended with a visible note. Interview history, amendments and decisions are
 * written once and read many times: the application role cannot change or remove them.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

export const INTERVIEW_MODES = ['in_person', 'video', 'phone'] as const;
const MODE_LIST = INTERVIEW_MODES.map((m) => `'${m}'`).join(', ');

/** Rounds of an opening. A row without an opening is an organisation default, copied on first use. */
export const interviewRounds = pgTable(
  'interview_rounds',
  {
    id: id(),
    orgId: orgRef(),
    openingId: uuid('opening_id').references(() => jobOpenings.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    position: integer('position').notNull(),
    durationMinutes: integer('duration_minutes').notNull().default(45),
    mode: text('mode').notNull().default('video'),
    scorecardTemplateId: uuid('scorecard_template_id').references(() => scorecardTemplates.id, {
      onDelete: 'set null',
    }),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('interview_rounds_default_name_uq')
      .on(t.orgId, t.name)
      .where(sql`${t.openingId} is null`),
    uniqueIndex('interview_rounds_opening_name_uq')
      .on(t.openingId, t.name)
      .where(sql`${t.openingId} is not null`),
    index('interview_rounds_opening_idx').on(t.orgId, t.openingId, t.position),
    check('interview_rounds_mode_ck', sql.raw(`"mode" in (${MODE_LIST})`)),
    check('interview_rounds_duration_ck', sql`${t.durationMinutes} between 10 and 480`),
    orgIsolation(t.orgId),
  ],
);

/** A scorecard template: competencies with descriptions and a rating scale. */
export const scorecardTemplates = pgTable(
  'scorecard_templates',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    description: text('description'),
    isDefault: boolean('is_default').notNull().default(false),
    active: boolean('active').notNull().default(true),
    scaleMin: integer('scale_min').notNull().default(1),
    scaleMax: integer('scale_max').notNull().default(5),
    /** One short label per level from `scaleMin` to `scaleMax`. */
    scaleLabels: jsonb('scale_labels').$type<string[]>().notNull().default([]),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('scorecard_templates_org_name_uq').on(t.orgId, t.name),
    uniqueIndex('scorecard_templates_one_default_uq')
      .on(t.orgId)
      .where(sql`${t.isDefault} and ${t.active}`),
    check(
      'scorecard_templates_scale_ck',
      sql`${t.scaleMin} < ${t.scaleMax} and ${t.scaleMax} <= 10`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const scorecardCompetencies = pgTable(
  'scorecard_competencies',
  {
    id: id(),
    orgId: orgRef(),
    templateId: uuid('template_id')
      .notNull()
      .references(() => scorecardTemplates.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    position: integer('position').notNull(),
  },
  (t) => [unique('scorecard_competencies_key_uq').on(t.templateId, t.key), orgIsolation(t.orgId)],
);

/** Which grade or designation a template is chosen for (one of the two per row). */
export const scorecardTemplateTargets = pgTable(
  'scorecard_template_targets',
  {
    id: id(),
    orgId: orgRef(),
    templateId: uuid('template_id')
      .notNull()
      .references(() => scorecardTemplates.id, { onDelete: 'cascade' }),
    gradeId: uuid('grade_id').references(() => grades.id),
    designationId: uuid('designation_id').references(() => designations.id),
  },
  (t) => [
    check(
      'scorecard_template_targets_one_ck',
      sql`(${t.gradeId} is null) <> (${t.designationId} is null)`,
    ),
    uniqueIndex('scorecard_template_targets_grade_uq')
      .on(t.orgId, t.gradeId)
      .where(sql`${t.gradeId} is not null`),
    uniqueIndex('scorecard_template_targets_designation_uq')
      .on(t.orgId, t.designationId)
      .where(sql`${t.designationId} is not null`),
    orgIsolation(t.orgId),
  ],
);

export const interviews = pgTable(
  'interviews',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    openingId: uuid('opening_id')
      .notNull()
      .references(() => jobOpenings.id),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    /** Scope columns, copied from the application. */
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    roundId: uuid('round_id').references(() => interviewRounds.id, { onDelete: 'set null' }),
    roundName: text('round_name').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    /** The organisation's time zone when the interview was set (invites print times in it). */
    timeZone: text('time_zone').notNull(),
    mode: text('mode').notNull(),
    location: text('location'),
    videoLink: text('video_link'),
    /** Internal notes for the panel. Never shown to the candidate. */
    notes: text('notes'),
    /** `scheduled`, `completed`, `cancelled`, `no_show`. */
    status: text('status').notNull().default('scheduled'),
    /** Stable for the life of the interview: calendars match updates and cancellations on it. */
    uid: text('uid').notNull(),
    /** Raised on every change that calendars must see (time, place, panel, cancel). */
    sequence: integer('sequence').notNull().default(0),
    candidateResponse: text('candidate_response').notNull().default('pending'),
    candidateResponseNote: text('candidate_response_note'),
    candidateRespondedAt: timestamp('candidate_responded_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    scorecardTemplateId: uuid('scorecard_template_id').references(() => scorecardTemplates.id, {
      onDelete: 'set null',
    }),
    /** The competencies and scale as they were when the interview was set. */
    scorecardSnapshot: jsonb('scorecard_snapshot').$type<ScorecardSnapshot>(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('interviews_uid_uq').on(t.uid),
    index('interviews_starts_idx').on(t.orgId, t.startsAt),
    index('interviews_application_idx').on(t.orgId, t.applicationId, t.startsAt),
    check('interviews_mode_ck', sql.raw(`"mode" in (${MODE_LIST})`)),
    check(
      'interviews_status_ck',
      sql`${t.status} in ('scheduled', 'completed', 'cancelled', 'no_show')`,
    ),
    check(
      'interviews_response_ck',
      sql`${t.candidateResponse} in ('pending', 'confirmed', 'reschedule_requested')`,
    ),
    check('interviews_time_ck', sql`${t.endsAt} > ${t.startsAt}`),
    orgIsolation(t.orgId),
  ],
);

export interface ScorecardSnapshot {
  scaleMin: number;
  scaleMax: number;
  scaleLabels: string[];
  competencies: { key: string; name: string; description: string }[];
}

export const interviewPanel = pgTable(
  'interview_panel_members',
  {
    interviewId: uuid('interview_id')
      .notNull()
      .references(() => interviews.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    orgId: orgRef(),
    isLead: boolean('is_lead').notNull().default(false),
    /** Set when taken off the panel; the row stays so given feedback keeps its owner. */
    removedAt: timestamp('removed_at', { withTimezone: true }),
    addedBy: uuid('added_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.interviewId, t.userId] }),
    index('interview_panel_user_idx').on(t.orgId, t.userId),
    orgIsolation(t.orgId),
  ],
);

/** Append-only history of an interview (scheduled, rescheduled, cancelled, answers of the candidate…). */
export const interviewEvents = pgTable(
  'interview_events',
  {
    id: id(),
    orgId: orgRef(),
    interviewId: uuid('interview_id')
      .notNull()
      .references(() => interviews.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    actorUserId: uuid('actor_user_id'),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('interview_events_interview_idx').on(t.orgId, t.interviewId, t.createdAt),
    index('interview_events_application_idx').on(t.orgId, t.applicationId, t.createdAt),
    orgIsolation(t.orgId),
  ],
);

export const RECOMMENDATIONS = ['strong_hire', 'hire', 'no_hire', 'strong_no_hire'] as const;
const RECOMMENDATION_LIST = RECOMMENDATIONS.map((r) => `'${r}'`).join(', ');

export interface ScorecardRatings {
  [competencyKey: string]: { rating: number; note: string };
}

export const interviewScorecards = pgTable(
  'interview_scorecards',
  {
    id: id(),
    orgId: orgRef(),
    interviewId: uuid('interview_id')
      .notNull()
      .references(() => interviews.id, { onDelete: 'cascade' }),
    interviewerUserId: uuid('interviewer_user_id')
      .notNull()
      .references(() => users.id),
    /** `draft` can be edited; `submitted` is final (guard in the migration). */
    status: text('status').notNull().default('draft'),
    ratings: jsonb('ratings').$type<ScorecardRatings>().notNull().default({}),
    recommendation: text('recommendation'),
    summary: text('summary'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('interview_scorecards_uq').on(t.interviewId, t.interviewerUserId),
    index('interview_scorecards_interview_idx').on(t.orgId, t.interviewId),
    check('interview_scorecards_status_ck', sql`${t.status} in ('draft', 'submitted')`),
    check(
      'interview_scorecards_recommendation_ck',
      sql.raw(`"recommendation" is null or "recommendation" in (${RECOMMENDATION_LIST})`),
    ),
    check(
      'interview_scorecards_submitted_ck',
      sql`${t.status} = 'draft' or (${t.submittedAt} is not null and ${t.recommendation} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A note added to a submitted scorecard. Visible next to the scorecard; the original stays as it was. */
export const scorecardAmendments = pgTable(
  'scorecard_amendments',
  {
    id: id(),
    orgId: orgRef(),
    scorecardId: uuid('scorecard_id')
      .notNull()
      .references(() => interviewScorecards.id, { onDelete: 'cascade' }),
    note: text('note').notNull(),
    authorUserId: uuid('author_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('scorecard_amendments_idx').on(t.orgId, t.scorecardId, t.createdAt),
    check('scorecard_amendments_note_ck', sql`char_length(${t.note}) between 3 and 2000`),
    orgIsolation(t.orgId),
  ],
);

/** The hire or no-hire decision on an application. Goes through the approval engine. */
export const hiringDecisions = pgTable(
  'hiring_decisions',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    decision: text('decision').notNull(),
    rationale: text('rationale').notNull(),
    /** For `no_hire`: the reason from the pipeline's list. */
    rejectionReasonId: uuid('rejection_reason_id').references(() => rejectionReasons.id),
    /** `pending` (in approval), `approved`, `rejected`, `returned` (sent back), `withdrawn`. */
    status: text('status').notNull().default('pending'),
    /** The feedback as it stood when the decision was proposed (for the approver). */
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
    proposedBy: uuid('proposed_by').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: uuid('decided_by'),
    returnedComment: text('returned_comment'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('hiring_decisions_one_open_uq')
      .on(t.applicationId)
      .where(sql`${t.status} = 'pending'`),
    index('hiring_decisions_application_idx').on(t.orgId, t.applicationId, t.createdAt),
    check('hiring_decisions_decision_ck', sql`${t.decision} in ('hire', 'no_hire')`),
    check(
      'hiring_decisions_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'returned', 'withdrawn')`,
    ),
    check(
      'hiring_decisions_reason_ck',
      sql`${t.decision} = 'hire' or ${t.rejectionReasonId} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

// ── screening and assessments ────────────────────────────────────────────────────────────────────

export const QUESTION_KINDS = ['text', 'choice', 'number', 'yes_no'] as const;

export interface KnockoutRule {
  /** `choice` and `yes_no`: the answers that meet the requirement. `number`: the allowed range. */
  accept?: string[] | undefined;
  min?: number | undefined;
  max?: number | undefined;
}

/** Questions HR attaches to an opening; asked in the apply wizard, answers go to `extra_answers`. */
export const screeningQuestions = pgTable(
  'screening_questions',
  {
    id: id(),
    orgId: orgRef(),
    openingId: uuid('opening_id')
      .notNull()
      .references(() => jobOpenings.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    text: text('text').notNull(),
    kind: text('kind').notNull(),
    options: jsonb('options').$type<string[]>().notNull().default([]),
    required: boolean('required').notNull().default(false),
    position: integer('position').notNull(),
    /** Only flags the application; never rejects anyone. */
    knockout: jsonb('knockout').$type<KnockoutRule>(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('screening_questions_key_uq').on(t.openingId, t.key),
    index('screening_questions_opening_idx').on(t.orgId, t.openingId, t.position),
    check('screening_questions_kind_ck', sql`${t.kind} in ('text', 'choice', 'number', 'yes_no')`),
    orgIsolation(t.orgId),
  ],
);

export interface KnockoutFailure {
  questionKey: string;
  question: string;
  answer: string;
  /** `answer` (not an accepted answer), `below` or `above` the allowed range, `missing`. */
  reason: string;
}

/** The result of checking an application's answers against the knock-out criteria. */
export const applicationScreening = pgTable(
  'application_screening',
  {
    applicationId: uuid('application_id')
      .primaryKey()
      .references(() => applications.id, { onDelete: 'cascade' }),
    orgId: orgRef(),
    knockedOut: boolean('knocked_out').notNull().default(false),
    failures: jsonb('failures').$type<KnockoutFailure[]>().notNull().default([]),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('application_screening_flag_idx').on(t.orgId, t.knockedOut), orgIsolation(t.orgId)],
);

/** A test or exercise the candidate takes elsewhere: a link with a deadline, then the result. */
export const assessments = pgTable(
  'assessments',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    title: text('title').notNull(),
    link: text('link').notNull(),
    deadline: timestamp('deadline', { withTimezone: true }).notNull(),
    /** `sent`, `completed`, `cancelled`. */
    status: text('status').notNull().default('sent'),
    /** The message that carried the link (state of the delivery lives on the message). */
    messageId: uuid('message_id'),
    score: numeric('score', { precision: 7, scale: 2 }),
    maxScore: numeric('max_score', { precision: 7, scale: 2 }),
    notes: text('notes'),
    resultDocumentId: uuid('result_document_id').references(() => documents.id),
    recordedBy: uuid('recorded_by'),
    recordedAt: timestamp('recorded_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('assessments_application_idx').on(t.orgId, t.applicationId, t.createdAt),
    check('assessments_status_ck', sql`${t.status} in ('sent', 'completed', 'cancelled')`),
    check(
      'assessments_score_ck',
      sql`${t.score} is null or (${t.score} >= 0 and (${t.maxScore} is null or ${t.score} <= ${t.maxScore}))`,
    ),
    orgIsolation(t.orgId),
  ],
);

// ── references and background checks ─────────────────────────────────────────────────────────────

export const REFERENCE_OUTCOMES = [
  'pending',
  'positive',
  'mixed',
  'negative',
  'unreachable',
] as const;

export const candidateReferences = pgTable(
  'candidate_references',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    name: text('name').notNull(),
    organisation: text('organisation'),
    relationship: text('relationship').notNull(),
    /** Personal data of a third person: masked unless the viewer may see contact details. */
    phone: text('phone'),
    email: text('email'),
    outcome: text('outcome').notNull().default('pending'),
    notes: text('notes'),
    contactedAt: timestamp('contacted_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('candidate_references_application_idx').on(t.orgId, t.applicationId),
    check(
      'candidate_references_outcome_ck',
      sql`${t.outcome} in ('pending', 'positive', 'mixed', 'negative', 'unreachable')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** How many references are needed before a decision. A row without an opening is the organisation default. */
export const hiringCheckSettings = pgTable(
  'hiring_check_settings',
  {
    id: id(),
    orgId: orgRef(),
    openingId: uuid('opening_id').references(() => jobOpenings.id, { onDelete: 'cascade' }),
    referencesRequired: integer('references_required').notNull().default(0),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('hiring_check_settings_org_uq')
      .on(t.orgId)
      .where(sql`${t.openingId} is null`),
    uniqueIndex('hiring_check_settings_opening_uq')
      .on(t.openingId)
      .where(sql`${t.openingId} is not null`),
    check('hiring_check_settings_ck', sql`${t.referencesRequired} between 0 and 5`),
    orgIsolation(t.orgId),
  ],
);

export const BACKGROUND_CHECK_KINDS = [
  'education',
  'employment',
  'identity',
  'address',
  'court_records',
] as const;

export const backgroundChecks = pgTable(
  'background_checks',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    providerName: text('provider_name').notNull(),
    checks: text('checks').array().notNull(),
    /** `requested`, `in_progress`, `completed`, `cancelled`. */
    status: text('status').notNull().default('requested'),
    /** `clear` or `discrepancy`, once completed. */
    result: text('result'),
    resultNote: text('result_note'),
    /** The consent (core's consent records) that allowed the check to start. */
    consentId: uuid('consent_id')
      .notNull()
      .references(() => documentConsents.id),
    reportDocumentId: uuid('report_document_id').references(() => documents.id),
    requestedBy: uuid('requested_by').notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('background_checks_application_idx').on(t.orgId, t.applicationId, t.createdAt),
    check(
      'background_checks_status_ck',
      sql`${t.status} in ('requested', 'in_progress', 'completed', 'cancelled')`,
    ),
    check(
      'background_checks_result_ck',
      sql`${t.result} is null or ${t.result} in ('clear', 'discrepancy')`,
    ),
    check(
      'background_checks_done_ck',
      sql`(${t.status} = 'completed') = (${t.result} is not null)`,
    ),
    check('background_checks_checks_ck', sql`cardinality(${t.checks}) between 1 and 5`),
    orgIsolation(t.orgId),
  ],
);
