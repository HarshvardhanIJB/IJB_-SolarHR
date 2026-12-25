import { sql } from 'drizzle-orm';
import {
  bigint,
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
import { users } from './auth';
import { notificationDeliveries } from './notifications';
import { orgs } from './org';
import { grades } from './org-structure';
import { applications, jobOpenings } from './recruitment';

/*
 * Pipeline and candidates (WP-14). Stage sets are data: templates with ordered stages, copied into
 * each opening when it first needs them. Every stage has a fixed machine kind. Stage moves are
 * appended to an event table the application role can only insert into. A candidate groups the
 * applications of one person; messages, notes, tags and extraction suggestions hang off it.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

/** The fixed machine kinds. Later packages hook on kinds, never on names. */
export const STAGE_KIND_VALUES = [
  'new',
  'screening',
  'interview',
  'offer',
  'hired',
  'rejected',
  'withdrawn',
  'on_hold',
] as const;
const KIND_LIST = STAGE_KIND_VALUES.map((k) => `'${k}'`).join(', ');

/** A reusable stage set. One is the default; others apply to openings for the listed grades. */
export const pipelineTemplates = pgTable(
  'pipeline_templates',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('pipeline_templates_org_name_uq').on(t.orgId, t.name),
    uniqueIndex('pipeline_templates_one_default_uq')
      .on(t.orgId)
      .where(sql`${t.isDefault} and ${t.active}`),
    orgIsolation(t.orgId),
  ],
);

/** The grades a non-default template applies to (one template per grade). */
export const pipelineTemplateGrades = pgTable(
  'pipeline_template_grades',
  {
    id: id(),
    orgId: orgRef(),
    templateId: uuid('template_id')
      .notNull()
      .references(() => pipelineTemplates.id, { onDelete: 'cascade' }),
    gradeId: uuid('grade_id')
      .notNull()
      .references(() => grades.id),
  },
  (t) => [unique('pipeline_template_grades_uq').on(t.orgId, t.gradeId), orgIsolation(t.orgId)],
);

export const pipelineTemplateStages = pgTable(
  'pipeline_template_stages',
  {
    id: id(),
    orgId: orgRef(),
    templateId: uuid('template_id')
      .notNull()
      .references(() => pipelineTemplates.id, { onDelete: 'cascade' }),
    /** Stable within the template; carried into the opening's copy. */
    key: text('key').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    position: integer('position').notNull(),
    tint: integer('tint'),
  },
  (t) => [
    unique('pipeline_template_stages_key_uq').on(t.templateId, t.key),
    check('pipeline_template_stages_kind_ck', sql.raw(`"kind" in (${KIND_LIST})`)),
    orgIsolation(t.orgId),
  ],
);

/** An opening's own copy of the stages. Editing a template later does not touch these rows. */
export const openingStages = pgTable(
  'opening_stages',
  {
    id: id(),
    orgId: orgRef(),
    openingId: uuid('opening_id')
      .notNull()
      .references(() => jobOpenings.id, { onDelete: 'cascade' }),
    sourceTemplateId: uuid('source_template_id').references(() => pipelineTemplates.id, {
      onDelete: 'set null',
    }),
    key: text('key').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    position: integer('position').notNull(),
    tint: integer('tint'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('opening_stages_key_uq').on(t.openingId, t.key),
    index('opening_stages_opening_idx').on(t.orgId, t.openingId, t.position),
    check('opening_stages_kind_ck', sql.raw(`"kind" in (${KIND_LIST})`)),
    orgIsolation(t.orgId),
  ],
);

/** Why a candidate was rejected. Data, edited by HR; never shown to candidates. */
export const rejectionReasons = pgTable(
  'rejection_reasons',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    position: integer('position').notNull().default(0),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('rejection_reasons_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

/** The friendly status a candidate sees for each stage kind. Data; `labelKey` is a translation key. */
export const candidateStatusMap = pgTable(
  'candidate_status_map',
  {
    orgId: orgRef(),
    kind: text('kind').notNull(),
    labelKey: text('label_key').notNull(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.kind] }),
    check('candidate_status_map_kind_ck', sql.raw(`"kind" in (${KIND_LIST})`)),
    orgIsolation(t.orgId),
  ],
);

/** One row per organisation: the switches HR administrators own. */
export const recruitmentSettings = pgTable(
  'recruitment_settings',
  {
    orgId: uuid('org_id')
      .primaryKey()
      .references(() => orgs.id),
    /** Resume extraction by an outside processor. Off until an HR administrator turns it on. */
    extractionEnabled: boolean('extraction_enabled').notNull().default(false),
    extractionChangedBy: uuid('extraction_changed_by'),
    extractionChangedAt: timestamp('extraction_changed_at', { withTimezone: true }),
    /** Months a candidate stays in the talent pool after their last application; null = no limit. */
    poolRetentionMonths: integer('pool_retention_months'),
    ...timestamps(),
  },
  (t) => [
    check(
      'recruitment_settings_retention_ck',
      sql`${t.poolRetentionMonths} is null or ${t.poolRetentionMonths} between 1 and 240`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** REC-07 One person, however many applications. */
export const candidates = pgTable(
  'candidates',
  {
    id: id(),
    orgId: orgRef(),
    /** The candidate's account, when they have one. */
    userId: uuid('user_id').references(() => users.id),
    fullName: text('full_name').notNull(),
    /** Personal data: masked for staff without the contact permission. */
    phone: text('phone'),
    email: text('email'),
    /** Normalised keys used for matching (E.164 phone, lower-cased e-mail). */
    phoneKey: text('phone_key'),
    emailKey: text('email_key'),
    /** `active`, or `merged` once folded into another candidate (nothing is deleted). */
    status: text('status').notNull().default('active'),
    mergedIntoId: uuid('merged_into_id'),
    // The confirmed profile: only what a person accepted or typed.
    skills: text('skills')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    totalExperienceYears: numeric('total_experience_years', { precision: 4, scale: 1 }),
    solarExperience: boolean('solar_experience'),
    solarExperienceYears: numeric('solar_experience_years', { precision: 4, scale: 1 }),
    location: text('location'),
    /** Education, experience, certifications, solar project kinds. */
    profile: jsonb('profile').$type<Record<string, unknown>>().notNull().default({}),
    profileUpdatedAt: timestamp('profile_updated_at', { withTimezone: true }),
    consentWithdrawnAt: timestamp('consent_withdrawn_at', { withTimezone: true }),
    consentWithdrawnBy: uuid('consent_withdrawn_by'),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('candidates_user_idx').on(t.orgId, t.userId),
    index('candidates_phone_idx').on(t.orgId, t.phoneKey),
    index('candidates_email_idx').on(t.orgId, t.emailKey),
    index('candidates_skills_idx').using('gin', t.skills),
    check('candidates_status_ck', sql`${t.status} in ('active', 'merged')`),
    check('candidates_merge_ck', sql`(${t.status} = 'merged') = (${t.mergedIntoId} is not null)`),
    orgIsolation(t.orgId),
  ],
);

/** The board position of one application. Missing row = not yet placed (the first stage). */
export const applicationPipeline = pgTable(
  'application_pipeline',
  {
    applicationId: uuid('application_id')
      .primaryKey()
      .references(() => applications.id, { onDelete: 'cascade' }),
    orgId: orgRef(),
    openingId: uuid('opening_id')
      .notNull()
      .references(() => jobOpenings.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    stageId: uuid('stage_id')
      .notNull()
      .references(() => openingStages.id),
    /** Bumped by every move; a move names the version it saw, so two people cannot overwrite each other. */
    version: integer('version').notNull().default(0),
    stageEnteredAt: timestamp('stage_entered_at', { withTimezone: true }).notNull().defaultNow(),
    rejectionReasonId: uuid('rejection_reason_id').references(() => rejectionReasons.id),
    rejectionNote: text('rejection_note'),
    ...timestamps(),
  },
  (t) => [
    index('application_pipeline_stage_idx').on(t.orgId, t.openingId, t.stageId),
    index('application_pipeline_candidate_idx').on(t.orgId, t.candidateId),
    orgIsolation(t.orgId),
  ],
);

/** Append-only: every stage move. The application role can insert and read only. */
export const applicationStageEvents = pgTable(
  'application_stage_events',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    openingId: uuid('opening_id')
      .notNull()
      .references(() => jobOpenings.id, { onDelete: 'cascade' }),
    fromStageId: uuid('from_stage_id').references(() => openingStages.id),
    toStageId: uuid('to_stage_id')
      .notNull()
      .references(() => openingStages.id),
    fromKind: text('from_kind'),
    toKind: text('to_kind').notNull(),
    fromName: text('from_name'),
    toName: text('to_name').notNull(),
    reasonId: uuid('reason_id').references(() => rejectionReasons.id),
    note: text('note'),
    /** `board`, `bulk`, `system` (the first placement) or `service` (a later package). */
    via: text('via').notNull(),
    actorUserId: uuid('actor_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** The order moves were written in: orders those of one instant (ids are random). */
    seq: bigint('seq', { mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
  },
  (t) => [
    index('application_stage_events_app_idx').on(t.orgId, t.applicationId, t.createdAt),
    orgIsolation(t.orgId),
  ],
);

export const candidateTags = pgTable(
  'candidate_tags',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    tint: integer('tint'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('candidate_tags_uq').on(t.orgId, t.name), orgIsolation(t.orgId)],
);

export const candidateTagLinks = pgTable(
  'candidate_tag_links',
  {
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => candidateTags.id),
    orgId: orgRef(),
    addedBy: uuid('added_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.candidateId, t.tagId] }), orgIsolation(t.orgId)],
);

/** Notes with @mentions. Append-only (the application role cannot change or delete them). */
export const candidateNotes = pgTable(
  'candidate_notes',
  {
    id: id(),
    orgId: orgRef(),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    applicationId: uuid('application_id').references(() => applications.id, {
      onDelete: 'cascade',
    }),
    body: text('body').notNull(),
    mentions: uuid('mentions')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    authorUserId: uuid('author_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('candidate_notes_candidate_idx').on(t.orgId, t.candidateId, t.createdAt),
    check('candidate_notes_body_ck', sql`char_length(${t.body}) between 1 and 4000`),
    orgIsolation(t.orgId),
  ],
);

/** "These two may be the same person." HR merges or dismisses; a merge deletes nothing. */
export const candidateDuplicates = pgTable(
  'candidate_duplicates',
  {
    id: id(),
    orgId: orgRef(),
    candidateAId: uuid('candidate_a_id')
      .notNull()
      .references(() => candidates.id),
    candidateBId: uuid('candidate_b_id')
      .notNull()
      .references(() => candidates.id),
    reason: text('reason').notNull(),
    score: integer('score').notNull(),
    status: text('status').notNull().default('open'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('candidate_duplicates_pair_uq').on(t.candidateAId, t.candidateBId),
    check('candidate_duplicates_order_ck', sql`${t.candidateAId} < ${t.candidateBId}`),
    check('candidate_duplicates_status_ck', sql`${t.status} in ('open', 'merged', 'dismissed')`),
    orgIsolation(t.orgId),
  ],
);

/** Who was folded into whom, and which applications moved. */
export const candidateMerges = pgTable(
  'candidate_merges',
  {
    id: id(),
    orgId: orgRef(),
    fromCandidateId: uuid('from_candidate_id')
      .notNull()
      .references(() => candidates.id),
    intoCandidateId: uuid('into_candidate_id')
      .notNull()
      .references(() => candidates.id),
    applicationIds: uuid('application_ids').array().notNull(),
    mergedBy: uuid('merged_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [orgIsolation(t.orgId)],
);

/** REC-05 A resume extraction run. The result is a set of suggestions, never the profile. */
export const resumeExtractions = pgTable(
  'resume_extractions',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id').references(() => candidates.id),
    /** queued, running, done, failed, skipped (not set up or switched off). */
    status: text('status').notNull().default('queued'),
    model: text('model'),
    errorCode: text('error_code'),
    /** Validated suggestions (field → value, confidence, snippet). */
    result: jsonb('result').$type<Record<string, unknown>>(),
    requestedBy: uuid('requested_by'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('resume_extractions_app_idx').on(t.orgId, t.applicationId, t.requestedAt),
    check(
      'resume_extractions_status_ck',
      sql`${t.status} in ('queued', 'running', 'done', 'failed', 'skipped')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A person's decision on one suggested field. Only accepted or edited values reach the profile. */
export const extractionFieldDecisions = pgTable(
  'extraction_field_decisions',
  {
    extractionId: uuid('extraction_id')
      .notNull()
      .references(() => resumeExtractions.id, { onDelete: 'cascade' }),
    fieldKey: text('field_key').notNull(),
    orgId: orgRef(),
    decision: text('decision').notNull(),
    /** The value that went to the profile (for `edited`, what the person typed). */
    value: jsonb('value').$type<unknown>(),
    decidedBy: uuid('decided_by').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.extractionId, t.fieldKey] }),
    check(
      'extraction_field_decisions_ck',
      sql`${t.decision} in ('accepted', 'edited', 'rejected')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Message templates for candidates (e-mail and SMS). Merge fields come from an allow-list. */
export const messageTemplates = pgTable(
  'candidate_message_templates',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    channel: text('channel').notNull(),
    purpose: text('purpose').notNull().default('general'),
    subject: text('subject'),
    body: text('body').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('candidate_message_templates_uq').on(t.orgId, t.key),
    check('candidate_message_templates_channel_ck', sql`${t.channel} in ('email', 'sms')`),
    orgIsolation(t.orgId),
  ],
);

/** Every message sent to a candidate, with its delivery (state comes from the outbox row). */
export const candidateMessages = pgTable(
  'candidate_messages',
  {
    id: id(),
    orgId: orgRef(),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    applicationId: uuid('application_id').references(() => applications.id, {
      onDelete: 'cascade',
    }),
    templateId: uuid('template_id').references(() => messageTemplates.id, {
      onDelete: 'set null',
    }),
    /** The opening an invitation points at. */
    openingId: uuid('opening_id').references(() => jobOpenings.id, { onDelete: 'set null' }),
    channel: text('channel').notNull(),
    purpose: text('purpose').notNull(),
    /** Masked destination, for display. The real address lives only on the outbox row. */
    destinationMasked: text('destination_masked').notNull(),
    subject: text('subject'),
    body: text('body').notNull(),
    deliveryId: uuid('delivery_id').references(() => notificationDeliveries.id, {
      onDelete: 'set null',
    }),
    /** Set when nothing could be queued (no address, candidate withdrew consent). */
    skippedReason: text('skipped_reason'),
    sentBy: uuid('sent_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('candidate_messages_candidate_idx').on(t.orgId, t.candidateId, t.createdAt),
    check('candidate_messages_channel_ck', sql`${t.channel} in ('email', 'sms')`),
    orgIsolation(t.orgId),
  ],
);

/** Saved talent-pool searches. */
export const talentPoolViews = pgTable(
  'talent_pool_views',
  {
    id: id(),
    orgId: orgRef(),
    userId: uuid('user_id').notNull(),
    name: text('name').notNull(),
    filters: jsonb('filters').$type<Record<string, unknown>>().notNull().default({}),
    shared: boolean('shared').notNull().default(false),
    ...timestamps(),
  },
  (t) => [unique('talent_pool_views_uq').on(t.orgId, t.userId, t.name), orgIsolation(t.orgId)],
);
