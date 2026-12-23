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
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';

/*
 * Helpdesk, grievance and POSH (WP-53).
 *
 * Ordinary help cases (`helpdesk_*`): categories with an owner group, targets per category and
 * priority, cases with a conversation (public replies and internal notes), a FAQ.
 *
 * Confidential matters (`committees`, `committee_*`, `confidential_cases`, `case_*`): a grievance or a
 * complaint of sexual harassment goes to a committee and to nobody else. Who may read a row is
 * decided in the database: migration 0042 adds a RESTRICTIVE row-level-security policy to every
 * table below that calls SECURITY DEFINER functions reading `app.user_id`. A case is a party's or a
 * current member's to read, minus anyone named in it or who declared a conflict; the person
 * complained about reads only what was served on them, after it was served. Statements, replies and
 * decisions are appended (the app role cannot update or delete them). Core's `audit_log` carries a
 * matching restrictive policy for entries written under `confidential.*`.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const HELPDESK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const HELPDESK_STATUSES = ['open', 'waiting_employee', 'resolved', 'closed'] as const;
export const HELPDESK_MESSAGE_KINDS = ['public', 'internal', 'system'] as const;

export const COMMITTEE_KINDS = ['grievance', 'posh'] as const;
export const MEMBER_ROLES = ['presiding', 'member', 'external'] as const;
export const COMMITTEE_CHANGE_KINDS = ['add', 'remove'] as const;
export const COMMITTEE_CHANGE_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export const PARTY_ROLES = ['complainant', 'respondent', 'named'] as const;
export const ENTRY_KINDS = [
  'statement',
  'reply',
  'decision',
  'notice',
  'stage',
  'note',
  'conflict',
  'access',
  'appeal',
] as const;
/**
 * Who an entry is for. An entry for a respondent names that respondent (`recipient_user_id`): two people
 * complained about in one matter never read each other's notices, replies, files or decisions. A
 * decision for both sides is two entries written together.
 */
export const ENTRY_AUDIENCES = ['committee', 'complainant', 'respondent'] as const;

/** Ordinary help case categories. The owner group is a role key; a sensitive one is that group's alone. */
export const helpdeskCategories = pgTable(
  'helpdesk_categories',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    ownerRoleKey: text('owner_role_key').notNull(),
    sensitive: boolean('sensitive').notNull().default(false),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(100),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('helpdesk_categories_key_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

/** First-response and resolution targets (hours of working time the clock runs) per category and priority. */
export const helpdeskCategoryTargets = pgTable(
  'helpdesk_category_targets',
  {
    id: id(),
    orgId: orgRef(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => helpdeskCategories.id),
    priority: text('priority').notNull(),
    firstResponseHours: integer('first_response_hours').notNull(),
    resolutionHours: integer('resolution_hours').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('helpdesk_category_targets_uq').on(t.categoryId, t.priority),
    check(
      'helpdesk_category_targets_priority_ck',
      sql`${t.priority} in (${list(HELPDESK_PRIORITIES)})`,
    ),
    check(
      'helpdesk_category_targets_hours_ck',
      sql`${t.firstResponseHours} > 0 and ${t.resolutionHours} >= ${t.firstResponseHours}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const helpdeskCases = pgTable(
  'helpdesk_cases',
  {
    id: id(),
    orgId: orgRef(),
    reference: text('reference').notNull(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => helpdeskCategories.id),
    priority: text('priority').notNull().default('normal'),
    subject: text('subject').notNull(),
    status: text('status').notNull().default('open'),
    requesterUserId: uuid('requester_user_id').notNull(),
    ownerUserId: uuid('owner_user_id'),
    /** The clock starts here (the service's clock, so tests can move it). */
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
    firstResponseAt: timestamp('first_response_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** Set while the case waits for the employee: the target clock is paused. */
    waitingSince: timestamp('waiting_since', { withTimezone: true }),
    /** Whole minutes already spent waiting for the employee. */
    pausedMinutes: integer('paused_minutes').notNull().default(0),
    /** Working minutes the clock had run when the first reply and the resolution were given. */
    firstResponseMinutes: integer('first_response_minutes'),
    resolutionMinutes: integer('resolution_minutes'),
    reopenedCount: integer('reopened_count').notNull().default(0),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('helpdesk_cases_reference_uq').on(t.orgId, t.reference),
    index('helpdesk_cases_requester_idx').on(t.orgId, t.requesterUserId, t.openedAt),
    index('helpdesk_cases_queue_idx').on(t.orgId, t.status, t.categoryId),
    check('helpdesk_cases_status_ck', sql`${t.status} in (${list(HELPDESK_STATUSES)})`),
    check('helpdesk_cases_priority_ck', sql`${t.priority} in (${list(HELPDESK_PRIORITIES)})`),
    orgIsolation(t.orgId),
  ],
);

/** The conversation of a case. Public replies reach the employee; internal notes never do. Append-only. */
export const helpdeskMessages = pgTable(
  'helpdesk_messages',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => helpdeskCases.id),
    kind: text('kind').notNull(),
    authorUserId: uuid('author_user_id'),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('helpdesk_messages_case_idx').on(t.caseId, t.createdAt),
    check('helpdesk_messages_kind_ck', sql`${t.kind} in (${list(HELPDESK_MESSAGE_KINDS)})`),
    orgIsolation(t.orgId),
  ],
);

/** FAQ articles written by HR and offered while a person types a subject. */
export const helpdeskFaq = pgTable(
  'helpdesk_faq',
  {
    id: id(),
    orgId: orgRef(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    categoryId: uuid('category_id').references(() => helpdeskCategories.id),
    keywords: text('keywords').notNull().default(''),
    published: boolean('published').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('helpdesk_faq_idx').on(t.orgId, t.published), orgIsolation(t.orgId)],
);

/** The Internal Committee (posh) and the grievance committee: one each per organisation. */
export const committees = pgTable(
  'committees',
  {
    id: id(),
    orgId: orgRef(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('committees_kind_uq').on(t.orgId, t.kind),
    check('committees_kind_ck', sql`${t.kind} in (${list(COMMITTEE_KINDS)})`),
    orgIsolation(t.orgId),
  ],
);

/** A change to a committee: proposed by one user, decided by another. Both are recorded. */
export const committeeChanges = pgTable(
  'committee_changes',
  {
    id: id(),
    orgId: orgRef(),
    committeeId: uuid('committee_id')
      .notNull()
      .references(() => committees.id),
    kind: text('kind').notNull(),
    /** The member added or removed. */
    userId: uuid('user_id').notNull(),
    memberRole: text('member_role').notNull().default('member'),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    proposedBy: uuid('proposed_by').notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('committee_changes_idx').on(t.orgId, t.committeeId, t.status),
    check('committee_changes_kind_ck', sql`${t.kind} in (${list(COMMITTEE_CHANGE_KINDS)})`),
    check('committee_changes_role_ck', sql`${t.memberRole} in (${list(MEMBER_ROLES)})`),
    check('committee_changes_status_ck', sql`${t.status} in (${list(COMMITTEE_CHANGE_STATUSES)})`),
    check('committee_changes_not_self_ck', sql`${t.proposedBy} <> ${t.userId}`),
    check(
      'committee_changes_decider_ck',
      sql`${t.decidedBy} is null or (${t.decidedBy} <> ${t.proposedBy} and ${t.decidedBy} <> ${t.userId})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Current members have `left_at` null. A row exists only through an approved change (migration guard). */
export const committeeMembers = pgTable(
  'committee_members',
  {
    id: id(),
    orgId: orgRef(),
    committeeId: uuid('committee_id')
      .notNull()
      .references(() => committees.id),
    userId: uuid('user_id').notNull(),
    role: text('role').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp('left_at', { withTimezone: true }),
    changeId: uuid('change_id')
      .notNull()
      .references(() => committeeChanges.id),
  },
  (t) => [
    unique('committee_members_change_uq').on(t.changeId),
    uniqueIndex('committee_members_current_uq')
      .on(t.committeeId, t.userId)
      .where(sql`${t.leftAt} is null`),
    uniqueIndex('committee_members_presiding_uq')
      .on(t.committeeId)
      .where(sql`${t.leftAt} is null and ${t.role} = 'presiding'`),
    index('committee_members_user_idx').on(t.orgId, t.userId),
    check('committee_members_role_ck', sql`${t.role} in (${list(MEMBER_ROLES)})`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A confidential matter's header. It carries no identity, no date and no stage: only what a person
 * served with the matter may know exists (its kind and its reference). Who raised it is a row of
 * `case_parties` (role complainant); where it stands is `case_state`. Never updated (migration guard).
 */
export const confidentialCases = pgTable(
  'confidential_cases',
  {
    id: id(),
    orgId: orgRef(),
    committeeId: uuid('committee_id')
      .notNull()
      .references(() => committees.id),
    kind: text('kind').notNull(),
    /** Random, never sequential and never from the shared number sequences: it must not let anyone count the matters. */
    reference: text('reference').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('confidential_cases_reference_uq').on(t.orgId, t.reference),
    index('confidential_cases_committee_idx').on(t.orgId, t.committeeId),
    check('confidential_cases_kind_ck', sql`${t.kind} in (${list(COMMITTEE_KINDS)})`),
    orgIsolation(t.orgId),
  ],
);

/** Where a matter stands. Read by the person who raised it and by the committee, never by the person complained about. */
export const caseState = pgTable(
  'case_state',
  {
    caseId: uuid('case_id')
      .primaryKey()
      .references(() => confidentialCases.id),
    orgId: orgRef(),
    stage: text('stage').notNull(),
    /** The organisation's date the current stage began (the service's clock). */
    stageStartedOn: date('stage_started_on').notNull(),
    raisedOn: date('raised_on').notNull(),
    incidentOn: date('incident_on'),
    filedLate: boolean('filed_late').notNull().default(false),
    aboutManager: boolean('about_manager').notNull().default(false),
    /** The presiding member was named: the rest of the committee has it, and the case says so. */
    presidingNamed: boolean('presiding_named').notNull().default(false),
    appealUsed: boolean('appeal_used').notNull().default(false),
    /** Date the case reached `closed` (an appeal is counted from it). */
    closedOn: date('closed_on'),
    /** `stage:startedOn` of the late stage already escalated to the presiding member (the sweep's mark). */
    escalatedFor: text('escalated_for'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('case_state_stage_idx').on(t.orgId, t.stage), orgIsolation(t.orgId)],
);

/**
 * People in a matter: the one who raised it, the person complained about and anyone named. A party
 * reads only their own row (a respondent only once `served_at` is set); the committee reads them all.
 */
export const caseParties = pgTable(
  'case_parties',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => confidentialCases.id),
    userId: uuid('user_id').notNull(),
    role: text('role').notNull(),
    servedAt: timestamp('served_at', { withTimezone: true }),
    servedBy: uuid('served_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('case_parties_uq').on(t.caseId, t.userId),
    index('case_parties_user_idx').on(t.orgId, t.userId),
    uniqueIndex('case_parties_one_complainant_uq')
      .on(t.caseId)
      .where(sql`${t.role} = 'complainant'`),
    check('case_parties_role_ck', sql`${t.role} in (${list(PARTY_ROLES)})`),
    check('case_parties_served_ck', sql`${t.servedAt} is null or ${t.role} = 'respondent'`),
    orgIsolation(t.orgId),
  ],
);

/** A member who declares a conflict is excluded from that matter from then on. */
export const caseConflicts = pgTable(
  'case_conflicts',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => confidentialCases.id),
    userId: uuid('user_id').notNull(),
    reason: text('reason').notNull(),
    declaredAt: timestamp('declared_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('case_conflicts_uq').on(t.caseId, t.userId), orgIsolation(t.orgId)],
);

/** The presiding member opens a matter that began before a member joined, with a reason. */
export const caseAccessGrants = pgTable(
  'case_access_grants',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => confidentialCases.id),
    userId: uuid('user_id').notNull(),
    reason: text('reason').notNull(),
    grantedBy: uuid('granted_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('case_access_grants_uq').on(t.caseId, t.userId), orgIsolation(t.orgId)],
);

/** Everything written in a matter. Append-only; the audience says who reads it. */
export const caseEntries = pgTable(
  'case_entries',
  {
    id: id(),
    /** The order things were written in (entries of one transaction share a time). */
    seq: bigint('seq', { mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => confidentialCases.id),
    kind: text('kind').notNull(),
    audience: text('audience').notNull(),
    authorUserId: uuid('author_user_id').notNull(),
    /** The person complained about this entry is addressed to (audience `respondent`), otherwise null. */
    recipientUserId: uuid('recipient_user_id'),
    body: text('body').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('case_entries_case_idx').on(t.caseId, t.createdAt),
    check('case_entries_kind_ck', sql`${t.kind} in (${list(ENTRY_KINDS)})`),
    check('case_entries_audience_ck', sql`${t.audience} in (${list(ENTRY_AUDIENCES)})`),
    check(
      'case_entries_recipient_ck',
      sql`(${t.audience} = 'respondent') = (${t.recipientUserId} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Files attached to a matter. Their bytes sit in the object store under a key only this table knows. */
export const caseAttachments = pgTable(
  'case_attachments',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => confidentialCases.id),
    audience: text('audience').notNull(),
    authorUserId: uuid('author_user_id').notNull(),
    recipientUserId: uuid('recipient_user_id'),
    fileName: text('file_name').notNull(),
    mediaType: text('media_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('case_attachments_case_idx').on(t.caseId),
    check('case_attachments_audience_ck', sql`${t.audience} in (${list(ENTRY_AUDIENCES)})`),
    check(
      'case_attachments_recipient_ck',
      sql`(${t.audience} = 'respondent') = (${t.recipientUserId} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type HelpdeskCategoryRow = typeof helpdeskCategories.$inferSelect;
export type HelpdeskCaseRow = typeof helpdeskCases.$inferSelect;
export type HelpdeskMessageRow = typeof helpdeskMessages.$inferSelect;
export type HelpdeskFaqRow = typeof helpdeskFaq.$inferSelect;
export type CommitteeRow = typeof committees.$inferSelect;
export type CommitteeMemberRow = typeof committeeMembers.$inferSelect;
export type CommitteeChangeRow = typeof committeeChanges.$inferSelect;
export type ConfidentialCaseRow = typeof confidentialCases.$inferSelect;
export type CaseStateRow = typeof caseState.$inferSelect;
export type CasePartyRow = typeof caseParties.$inferSelect;
export type CaseEntryRow = typeof caseEntries.$inferSelect;
export type CaseAttachmentRow = typeof caseAttachments.$inferSelect;
