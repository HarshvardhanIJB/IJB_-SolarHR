import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';
import { people } from './org-structure';

/*
 * Recognition, surveys and announcements (WP-51). Company values and award types are data. A kudos
 * is public. An anonymous survey's answer is kept so that nothing in the database says who gave it:
 * see `engagementSurveyResponses` and the hand-written block of the migration.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = (name: string) =>
  uuid(name)
    .notNull()
    .references(() => people.id);

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const SURVEY_STATUSES = ['draft', 'scheduled', 'open', 'closed'] as const;
export const SURVEY_REPEATS = ['none', 'weekly', 'fortnightly', 'monthly', 'quarterly'] as const;
export const ANNOUNCEMENT_STATUSES = ['draft', 'published', 'withdrawn'] as const;
export const AWARD_STATUSES = [
  'pending',
  'sent_back',
  'approved',
  'rejected',
  'withdrawn',
] as const;
export const PUBLICATION_STATUSES = ['active', 'stopped'] as const;

/** Who something is for. An empty list does not filter; all four empty means everyone who works here. */
export interface AudienceFilter {
  departmentIds: string[];
  locationIds: string[];
  gradeIds: string[];
  legalEntityIds: string[];
}

export interface SurveyQuestion {
  id: string;
  /** `scale` 1–5, `single` / `multiple` choice, free `text`, `nps` 0–10 "would you recommend". */
  kind: 'scale' | 'single' | 'multiple' | 'text' | 'nps';
  prompt: string;
  options: string[];
  required: boolean;
}

export interface TenureBand {
  label: string;
  /** Lowest number of completed months in the band. */
  minMonths: number;
}

export interface GradeBand {
  label: string;
  /** Highest grade rank in the band (rank 0 is the top of the company). */
  maxRank: number;
}

/** One row per organisation; absent means the defaults of the module. */
export const engagementSettings = pgTable(
  'engagement_settings',
  {
    orgId: orgRef().primaryKey(),
    /** No group smaller than this appears in an anonymous survey's results. */
    minGroupSize: integer('min_group_size').notNull().default(5),
    tenureBands: jsonb('tenure_bands').$type<TenureBand[]>().notNull(),
    gradeBands: jsonb('grade_bands').$type<GradeBand[]>().notNull(),
    reminderEveryDays: integer('reminder_every_days').notNull().default(3),
    updatedBy: uuid('updated_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('engagement_settings_min_ck', sql`${t.minGroupSize} >= 3`),
    check('engagement_settings_reminder_ck', sql`${t.reminderEveryDays} >= 1`),
    orgIsolation(t.orgId),
  ],
);

export const engagementValues = pgTable(
  'engagement_values',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('engagement_values_key_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

export const engagementKudos = pgTable(
  'engagement_kudos',
  {
    id: id(),
    orgId: orgRef(),
    fromPersonId: personRef('from_person_id'),
    toPersonId: personRef('to_person_id'),
    valueId: uuid('value_id')
      .notNull()
      .references(() => engagementValues.id),
    message: text('message').notNull(),
    hiddenAt: timestamp('hidden_at', { withTimezone: true }),
    hiddenBy: uuid('hidden_by'),
    hiddenReason: text('hidden_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('engagement_kudos_not_self_ck', sql`${t.fromPersonId} <> ${t.toPersonId}`),
    check('engagement_kudos_hidden_ck', sql`(${t.hiddenAt} is null) = (${t.hiddenReason} is null)`),
    index('engagement_kudos_feed_idx').on(t.orgId, t.createdAt),
    index('engagement_kudos_to_idx').on(t.toPersonId),
    orgIsolation(t.orgId),
  ],
);

export const engagementAwardTypes = pgTable(
  'engagement_award_types',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('engagement_award_types_key_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

/** A nomination; approved through the approval engine, then announced. It carries no money. */
export const engagementAwards = pgTable(
  'engagement_awards',
  {
    id: id(),
    orgId: orgRef(),
    typeId: uuid('type_id')
      .notNull()
      .references(() => engagementAwardTypes.id),
    personId: personRef('person_id'),
    nominatorPersonId: uuid('nominator_person_id').references(() => people.id),
    citation: text('citation').notNull(),
    status: text('status').notNull().default('pending'),
    announcedOn: date('announced_on'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    check('engagement_awards_status_ck', sql`${t.status} in (${list(AWARD_STATUSES)})`),
    index('engagement_awards_status_idx').on(t.orgId, t.status),
    orgIsolation(t.orgId),
  ],
);

/** One run of a survey. A repeating pulse is a series of runs with one `seriesId`. */
export const engagementSurveys = pgTable(
  'engagement_surveys',
  {
    id: id(),
    orgId: orgRef(),
    seriesId: uuid('series_id').notNull(),
    occurrence: integer('occurrence').notNull().default(1),
    title: text('title').notNull(),
    intro: text('intro').notNull().default(''),
    anonymous: boolean('anonymous').notNull(),
    /** What an anonymous answer records about its author's group, chosen by the survey's author. */
    groupAttributes: jsonb('group_attributes').$type<string[]>().notNull(),
    /** Frozen when the survey is published. */
    minGroupSize: integer('min_group_size').notNull(),
    audience: jsonb('audience').$type<AudienceFilter>().notNull(),
    questions: jsonb('questions').$type<SurveyQuestion[]>().notNull(),
    status: text('status').notNull().default('draft'),
    opensOn: date('opens_on').notNull(),
    closesOn: date('closes_on').notNull(),
    repeats: text('repeats').notNull().default('none'),
    /** When the audience was told it was open. */
    announcedOn: date('announced_on'),
    lastRemindedOn: date('last_reminded_on'),
    closedOn: date('closed_on'),
    /**
     * How many had answered: while open, as of the last night's count (anonymous surveys); when it
     * closes, the database sets the final number and deletes the list of who had answered in the
     * same step, so that afterwards nothing says who answered.
     */
    answeredCount: integer('answered_count'),
    countedOn: date('counted_on'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('engagement_surveys_run_uq').on(t.seriesId, t.occurrence),
    index('engagement_surveys_status_idx').on(t.orgId, t.status),
    check('engagement_surveys_status_ck', sql`${t.status} in (${list(SURVEY_STATUSES)})`),
    check('engagement_surveys_repeats_ck', sql`${t.repeats} in (${list(SURVEY_REPEATS)})`),
    check('engagement_surveys_dates_ck', sql`${t.closesOn} >= ${t.opensOn}`),
    check('engagement_surveys_min_ck', sql`${t.minGroupSize} >= 3`),
    orgIsolation(t.orgId),
  ],
);

/**
 * An anonymous answer: a random id, its survey, and the sealed answers with the group values the
 * author chose. No person, user, session, address or time. The application role cannot write here:
 * only `engagement_submit_anonymous` does, which rewrites all rows of the survey in random order.
 */
export const engagementSurveyResponses = pgTable(
  'engagement_survey_responses',
  {
    id: id(),
    orgId: orgRef(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => engagementSurveys.id, { onDelete: 'cascade' }),
    payloadEnc: text('payload_enc').notNull(),
  },
  (t) => [index('engagement_survey_responses_survey_idx').on(t.surveyId), orgIsolation(t.orgId)],
);

/** Who has answered an anonymous survey (reminders, one answer each). No id, order or time. */
export const engagementSurveyParticipations = pgTable(
  'engagement_survey_participations',
  {
    orgId: orgRef(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => engagementSurveys.id, { onDelete: 'cascade' }),
    personId: personRef('person_id'),
  },
  (t) => [primaryKey({ columns: [t.surveyId, t.personId] }), orgIsolation(t.orgId)],
);

/** An answer to a named survey: the person is on it, and they were told so before answering. */
export const engagementSurveyNamedResponses = pgTable(
  'engagement_survey_named_responses',
  {
    id: id(),
    orgId: orgRef(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => engagementSurveys.id, { onDelete: 'cascade' }),
    personId: personRef('person_id'),
    payloadEnc: text('payload_enc').notNull(),
    answeredOn: date('answered_on').notNull(),
  },
  (t) => [unique('engagement_survey_named_uq').on(t.surveyId, t.personId), orgIsolation(t.orgId)],
);

export const engagementAnnouncements = pgTable(
  'engagement_announcements',
  {
    id: id(),
    orgId: orgRef(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    audience: jsonb('audience').$type<AudienceFilter>().notNull(),
    publishOn: date('publish_on').notNull(),
    /** The last day it is shown; empty means until withdrawn. */
    expiresOn: date('expires_on'),
    pinned: boolean('pinned').notNull().default(false),
    mustAcknowledge: boolean('must_acknowledge').notNull().default(false),
    ackDueOn: date('ack_due_on'),
    status: text('status').notNull().default('draft'),
    /** When the audience was told (by the publish or the worker). */
    announcedOn: date('announced_on'),
    lastRemindedOn: date('last_reminded_on'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    check(
      'engagement_announcements_status_ck',
      sql`${t.status} in (${list(ANNOUNCEMENT_STATUSES)})`,
    ),
    check(
      'engagement_announcements_dates_ck',
      sql`${t.expiresOn} is null or ${t.expiresOn} >= ${t.publishOn}`,
    ),
    index('engagement_announcements_status_idx').on(t.orgId, t.status),
    orgIsolation(t.orgId),
  ],
);

/** Who has read an announcement, and who acknowledged it. */
export const engagementAnnouncementReads = pgTable(
  'engagement_announcement_reads',
  {
    orgId: orgRef(),
    announcementId: uuid('announcement_id')
      .notNull()
      .references(() => engagementAnnouncements.id, { onDelete: 'cascade' }),
    personId: personRef('person_id'),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.announcementId, t.personId] }), orgIsolation(t.orgId)],
);

/**
 * A policy of the library (WP-18) published to an audience: everyone in it is asked to acknowledge
 * the version in force, and again when a new one takes effect. The asking and the signature are the
 * joining module's; this row only says who is asked.
 */
export const engagementPolicyPublications = pgTable(
  'engagement_policy_publications',
  {
    id: id(),
    orgId: orgRef(),
    policyKey: text('policy_key').notNull(),
    audience: jsonb('audience').$type<AudienceFilter>().notNull(),
    dueDays: integer('due_days').notNull().default(14),
    status: text('status').notNull().default('active'),
    lastRemindedOn: date('last_reminded_on'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('engagement_policy_publications_uq').on(t.orgId, t.policyKey),
    check('engagement_publications_status_ck', sql`${t.status} in (${list(PUBLICATION_STATUSES)})`),
    check('engagement_publications_due_ck', sql`${t.dueDays} between 1 and 365`),
    orgIsolation(t.orgId),
  ],
);

export type SurveyRow = typeof engagementSurveys.$inferSelect;
export type AnnouncementRow = typeof engagementAnnouncements.$inferSelect;
export type KudosRow = typeof engagementKudos.$inferSelect;
export type AwardRow = typeof engagementAwards.$inferSelect;
export type PublicationRow = typeof engagementPolicyPublications.$inferSelect;
