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
import { documents } from './documents';
import { signingRequests } from './esign';
import { departments, legalEntities, locations, orgs } from './org';
import { employments, grades, people, positions } from './org-structure';
import { applications } from './recruitment';
import { offers } from './offers';
import { onboardingCases } from './onboarding';

/*
 * Joining, policies and probation (WP-18): everything between a verified joiner and a confirmed
 * employee. A joining record exists for every accepted offer that has an onboarding case; it holds
 * the tasks (from task templates, which are data), the joining report and the conversion. Policy
 * acknowledgements hold who signed which version and when. Probation is a list of dated rows: an
 * extension is a new row, never an overwrite. History rows are written once and never changed.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

export const JOINING_STATUSES = ['preparing', 'joined', 'did_not_join'] as const;
export const JOINING_TASK_STATUSES = ['open', 'done', 'not_needed', 'cancelled'] as const;
export const JOINING_TASK_OWNER_KINDS = [
  'hr',
  'reporting_manager',
  'role',
  'buddy',
  'joiner',
] as const;
export const JOINING_POLICY_KINDS = ['document', 'undertaking'] as const;
export const JOINING_POLICY_TIMINGS = ['before_joining', 'after_joining'] as const;
export const JOINING_ACK_STATUSES = ['requested', 'ready', 'signed'] as const;
export const JOINING_CONVERSION_STATUSES = [
  'pending',
  'converted',
  'rejected',
  'withdrawn',
] as const;
export const PROBATION_RECOMMENDATIONS = ['confirm', 'extend', 'do_not_confirm'] as const;
export const PROBATION_REVIEW_STATUSES = [
  'awaiting_decision',
  'applied',
  'declined',
  'withdrawn',
] as const;
export const JOINING_LETTER_KINDS = ['confirmation', 'extension'] as const;
export const JOINING_LETTER_STATUSES = [
  'waiting_for_template',
  'queued',
  'ready',
  'failed',
] as const;

/** Organisation-wide numbers of joining and probation (data, read at each use). */
export const joiningSettings = pgTable(
  'joining_settings',
  {
    id: id(),
    orgId: orgRef(),
    /** Days before a task's due date on which its owner is reminded (the tightest reached is sent once). */
    taskReminderDays: integer('task_reminder_days').array().notNull(),
    /** Days before a policy's due date on which the joiner is reminded. */
    policyReminderDays: integer('policy_reminder_days').array().notNull(),
    /** Days before the end of probation on which the manager is reminded. */
    probationReminderDays: integer('probation_reminder_days').array().notNull(),
    /** A probation ending within this many days is "ending soon" in the tracker. */
    probationDueSoonDays: integer('probation_due_soon_days').notNull(),
    /** The welcome page shows on the staff side for this many days after joining. */
    welcomeDaysAfterJoining: integer('welcome_days_after_joining').notNull(),
    /** Probation, extensions included, may not run longer than this many months in all. */
    probationMaxTotalMonths: integer('probation_max_total_months').notNull(),
    /** A signing request made for a joiner (a report, an undertaking) stays open this many days. */
    signingWindowDays: integer('signing_window_days').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('joining_settings_org_uq').on(t.orgId), orgIsolation(t.orgId)],
);

/** What there is to prepare for a joiner, who owns it and when it is due. Effective-dated data. */
export const joiningTaskTemplates = pgTable(
  'joining_task_templates',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    ownerKind: text('owner_kind').notNull(),
    /** For `role` owners: the key of the role whose holders do it (for example IT support). */
    ownerRoleKey: text('owner_role_key'),
    /** Days from the joining date: negative is before, positive after. */
    dueOffsetDays: integer('due_offset_days').notNull(),
    conditions: jsonb('conditions')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<unknown[]>(),
    blocksConversion: boolean('blocks_conversion').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('joining_task_templates_key_uq').on(t.orgId, t.key, t.effectiveFrom),
    check(
      'joining_task_templates_owner_ck',
      sql`${t.ownerKind} in (${sql.raw(list(JOINING_TASK_OWNER_KINDS))})`,
    ),
    check(
      'joining_task_templates_role_ck',
      sql`${t.ownerKind} <> 'role' or ${t.ownerRoleKey} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The first-day and first-week plan shown on the welcome page. Most specific match wins. */
export const joiningPlanTemplates = pgTable(
  'joining_plan_templates',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    title: text('title').notNull(),
    departmentId: uuid('department_id').references(() => departments.id),
    locationKind: text('location_kind'),
    /** `[{ when: 'first_day' | 'first_week', time: 'HH:MM' | null, text }]` */
    items: jsonb('items')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<unknown[]>(),
    sortOrder: integer('sort_order').notNull().default(0),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('joining_plan_templates_key_uq').on(t.orgId, t.key, t.effectiveFrom),
    orgIsolation(t.orgId),
  ],
);

/** One per accepted offer that has an onboarding case: the joiner's way to employment. */
export const joinings = pgTable(
  'joinings',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    candidateUserId: uuid('candidate_user_id'),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id, { onDelete: 'cascade' }),
    gradeId: uuid('grade_id')
      .notNull()
      .references(() => grades.id),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    locationId: uuid('location_id').references(() => locations.id),
    /** The facts that tasks, policies and plans read (the case's, copied once). */
    facts: jsonb('facts').notNull().$type<Record<string, unknown>>(),
    status: text('status').notNull().default('preparing'),
    joiningDate: date('joining_date').notNull(),
    originalJoiningDate: date('original_joining_date').notNull(),
    postponedTimes: integer('postponed_times').notNull().default(0),
    reportPlace: text('report_place'),
    reportTime: text('report_time'),
    contactName: text('contact_name'),
    buddyPersonId: uuid('buddy_person_id').references(() => people.id, { onDelete: 'cascade' }),
    buddyUserId: uuid('buddy_user_id'),
    employmentId: uuid('employment_id').references(() => employments.id, { onDelete: 'cascade' }),
    convertedAt: timestamp('converted_at', { withTimezone: true }),
    didNotJoinReason: text('did_not_join_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('joinings_application_uq').on(t.applicationId),
    uniqueIndex('joinings_case_uq').on(t.caseId),
    index('joinings_person_idx').on(t.orgId, t.personId),
    check('joinings_status_ck', sql`${t.status} in (${sql.raw(list(JOINING_STATUSES))})`),
    orgIsolation(t.orgId),
  ],
);

export const joiningTasks = pgTable(
  'joining_tasks',
  {
    id: id(),
    orgId: orgRef(),
    joiningId: uuid('joining_id')
      .notNull()
      .references(() => joinings.id, { onDelete: 'cascade' }),
    templateId: uuid('template_id').references(() => joiningTaskTemplates.id),
    key: text('key').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    ownerKind: text('owner_kind').notNull(),
    ownerRoleKey: text('owner_role_key'),
    /** The one person who does it: set for managers and buddies, by reassignment, or empty for a role or HR. */
    assigneeUserId: uuid('assignee_user_id'),
    dueOffsetDays: integer('due_offset_days').notNull(),
    dueDate: date('due_date').notNull(),
    blocksConversion: boolean('blocks_conversion').notNull().default(false),
    status: text('status').notNull().default('open'),
    note: text('note'),
    closedBy: uuid('closed_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull().default(0),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('joining_tasks_key_uq').on(t.joiningId, t.key),
    index('joining_tasks_assignee_idx').on(t.orgId, t.assigneeUserId),
    index('joining_tasks_role_idx').on(t.orgId, t.ownerRoleKey),
    check('joining_tasks_status_ck', sql`${t.status} in (${sql.raw(list(JOINING_TASK_STATUSES))})`),
    check(
      'joining_tasks_owner_ck',
      sql`${t.ownerKind} in (${sql.raw(list(JOINING_TASK_OWNER_KINDS))})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** What happened to a joining, written once. Never carries pay, an identity number or free text of a person. */
export const joiningEvents = pgTable(
  'joining_events',
  {
    id: id(),
    orgId: orgRef(),
    joiningId: uuid('joining_id')
      .notNull()
      .references(() => joinings.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    actorId: uuid('actor_id'),
    reason: text('reason'),
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('joining_events_joining_idx').on(t.joiningId, t.createdAt), orgIsolation(t.orgId)],
);

/** The joining report: reported at, place, signed by the joiner and confirmed by HR. */
export const joiningReports = pgTable(
  'joining_reports',
  {
    id: id(),
    orgId: orgRef(),
    joiningId: uuid('joining_id')
      .notNull()
      .references(() => joinings.id, { onDelete: 'cascade' }),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull(),
    reportedDate: date('reported_date').notNull(),
    place: text('place').notNull(),
    managerPersonId: uuid('manager_person_id').references(() => people.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id').references(() => documents.id),
    signingRequestId: uuid('signing_request_id').references(() => signingRequests.id),
    signState: text('sign_state').notNull().default('unsigned'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    confirmedBy: uuid('confirmed_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('joining_reports_joining_uq').on(t.joiningId),
    check('joining_reports_sign_ck', sql`${t.signState} in ('unsigned', 'signed')`),
    orgIsolation(t.orgId),
  ],
);

/** Conversion of a joiner into an employee: prepared by one person, approved by another. */
export const joiningConversions = pgTable(
  'joining_conversions',
  {
    id: id(),
    orgId: orgRef(),
    joiningId: uuid('joining_id')
      .notNull()
      .references(() => joinings.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('pending'),
    actualJoiningDate: date('actual_joining_date').notNull(),
    employmentType: text('employment_type').notNull(),
    /** A fixed-term contract's last day, as prepared. Converting writes it on the employment's details. */
    contractEndDate: date('contract_end_date'),
    workEmail: text('work_email').notNull(),
    /** `propose`: contribution settings are proposed to compensation at conversion; `later`: nothing is, HR sets them on the pay tab. */
    contributionMode: text('contribution_mode').notNull().default('later'),
    /** The preparer's choices (only for `propose`): none of them is assumed from anything. */
    pfMember: boolean('pf_member'),
    pfRestrictToCeiling: boolean('pf_restrict_to_ceiling'),
    pfEpsMember: boolean('pf_eps_member'),
    approvalRequestId: uuid('approval_request_id'),
    employmentId: uuid('employment_id').references(() => employments.id, { onDelete: 'cascade' }),
    preparedBy: uuid('prepared_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('joining_conversions_pending_uq')
      .on(t.joiningId)
      .where(sql`${t.status} = 'pending'`),
    uniqueIndex('joining_conversions_done_uq')
      .on(t.joiningId)
      .where(sql`${t.status} = 'converted'`),
    check(
      'joining_conversions_status_ck',
      sql`${t.status} in (${sql.raw(list(JOINING_CONVERSION_STATUSES))})`,
    ),
    check(
      'joining_conversions_contribution_ck',
      sql`(${t.contributionMode} = 'later' and ${t.pfMember} is null and ${t.pfRestrictToCeiling} is null and ${t.pfEpsMember} is null) or (${t.contributionMode} = 'propose' and ${t.pfMember} is not null and ${t.pfRestrictToCeiling} is not null and ${t.pfEpsMember} is not null and (${t.pfMember} or not ${t.pfEpsMember}))`,
    ),
    check('joining_conversions_type_ck', sql`${t.employmentType} in ('permanent', 'fixed_term')`),
    orgIsolation(t.orgId),
  ],
);

export const joiningPolicies = pgTable(
  'joining_policies',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    kind: text('kind').notNull().default('document'),
    requiresAcknowledgement: boolean('requires_acknowledgement').notNull().default(true),
    conditions: jsonb('conditions')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<unknown[]>(),
    timing: text('timing').notNull().default('before_joining'),
    /** For `after_joining`: signed within this many days after joining. */
    dueDaysAfterJoining: integer('due_days_after_joining'),
    sortOrder: integer('sort_order').notNull().default(0),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('joining_policies_key_uq').on(t.orgId, t.key, t.effectiveFrom),
    check('joining_policies_kind_ck', sql`${t.kind} in (${sql.raw(list(JOINING_POLICY_KINDS))})`),
    check(
      'joining_policies_timing_ck',
      sql`${t.timing} in (${sql.raw(list(JOINING_POLICY_TIMINGS))})`,
    ),
    check(
      'joining_policies_due_ck',
      sql`${t.timing} = 'before_joining' or ${t.dueDaysAfterJoining} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A version of a policy: an uploaded core document, or a core template for an undertaking. Never edited. */
export const joiningPolicyVersions = pgTable(
  'joining_policy_versions',
  {
    id: id(),
    orgId: orgRef(),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => joiningPolicies.id),
    versionNo: integer('version_no').notNull(),
    documentId: uuid('document_id').references(() => documents.id),
    templateKey: text('template_key'),
    summary: text('summary').notNull().default(''),
    effectiveFrom: date('effective_from').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('joining_policy_versions_uq').on(t.policyId, t.versionNo),
    check(
      'joining_policy_versions_source_ck',
      sql`(${t.documentId} is not null) <> (${t.templateKey} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Who signed which version of which policy, and when. One row per person and version. */
export const joiningAcknowledgements = pgTable(
  'joining_acknowledgements',
  {
    id: id(),
    orgId: orgRef(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    joiningId: uuid('joining_id').references(() => joinings.id, { onDelete: 'cascade' }),
    /** Where the person sits when asked (copied once), so HR in a department or entity sees the right rows. */
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    departmentId: uuid('department_id').references(() => departments.id),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => joiningPolicies.id),
    policyVersionId: uuid('policy_version_id')
      .notNull()
      .references(() => joiningPolicyVersions.id),
    status: text('status').notNull().default('requested'),
    dueDate: date('due_date'),
    requestedBy: uuid('requested_by'),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    /** A conflict-of-interest declaration's disclosure, in the person's own words. Never audited or notified. */
    disclosure: text('disclosure'),
    copyDocumentId: uuid('copy_document_id').references(() => documents.id),
    signingRequestId: uuid('signing_request_id').references(() => signingRequests.id),
    renderRequestId: uuid('render_request_id'),
    renderRequestedBy: uuid('render_requested_by'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    signedBy: uuid('signed_by'),
    /** `candidate` (before joining) or `employee` (after). */
    signedAs: text('signed_as'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('joining_ack_person_version_uq').on(t.personId, t.policyVersionId),
    index('joining_ack_status_idx').on(t.orgId, t.status),
    check('joining_ack_status_ck', sql`${t.status} in (${sql.raw(list(JOINING_ACK_STATUSES))})`),
    orgIsolation(t.orgId),
  ],
);

/** The end of probation as dated rows: the first from conversion, one more for every extension. */
export const probationPeriods = pgTable(
  'joining_probation_periods',
  {
    id: id(),
    orgId: orgRef(),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    departmentId: uuid('department_id').references(() => departments.id),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    /** The date this end applies from (conversion: the joining date; extension: the decision's date). */
    effectiveFrom: date('effective_from').notNull(),
    source: text('source').notNull(),
    monthsAdded: integer('months_added'),
    reviewId: uuid('review_id'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('joining_probation_periods_employment_idx').on(t.employmentId, t.effectiveFrom),
    check('joining_probation_periods_source_ck', sql`${t.source} in ('conversion', 'extension')`),
    check('joining_probation_periods_range_ck', sql`${t.endDate} >= ${t.startDate}`),
    orgIsolation(t.orgId),
  ],
);

export const probationReviews = pgTable(
  'joining_probation_reviews',
  {
    id: id(),
    orgId: orgRef(),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    departmentId: uuid('department_id').references(() => departments.id),
    periodId: uuid('period_id')
      .notNull()
      .references(() => probationPeriods.id, { onDelete: 'cascade' }),
    recommendation: text('recommendation').notNull(),
    extendMonths: integer('extend_months'),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('awaiting_decision'),
    recordedBy: uuid('recorded_by'),
    approvalRequestId: uuid('approval_request_id'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('joining_probation_reviews_open_uq')
      .on(t.employmentId)
      .where(sql`${t.status} = 'awaiting_decision'`),
    check(
      'joining_probation_reviews_rec_ck',
      sql`${t.recommendation} in (${sql.raw(list(PROBATION_RECOMMENDATIONS))})`,
    ),
    check(
      'joining_probation_reviews_status_ck',
      sql`${t.status} in (${sql.raw(list(PROBATION_REVIEW_STATUSES))})`,
    ),
    check(
      'joining_probation_reviews_months_ck',
      sql`(${t.recommendation} = 'extend') = (${t.extendMonths} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The confirmation and extension letters: queued for the worker through core's render queue. */
export const joiningLetters = pgTable(
  'joining_letters',
  {
    id: id(),
    orgId: orgRef(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id, { onDelete: 'cascade' }),
    reviewId: uuid('review_id').references(() => probationReviews.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    status: text('status').notNull(),
    renderRequestId: uuid('render_request_id'),
    requestedBy: uuid('requested_by'),
    documentId: uuid('document_id').references(() => documents.id),
    ...timestamps(),
  },
  (t) => [
    index('joining_letters_person_idx').on(t.orgId, t.personId),
    check('joining_letters_kind_ck', sql`${t.kind} in (${sql.raw(list(JOINING_LETTER_KINDS))})`),
    check(
      'joining_letters_status_ck',
      sql`${t.status} in (${sql.raw(list(JOINING_LETTER_STATUSES))})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One row per reminder sent: the unique key is the claim, so a sweep run twice sends nothing twice. */
export const joiningReminders = pgTable(
  'joining_reminders',
  {
    id: id(),
    orgId: orgRef(),
    /** `task`, `acknowledgement` or `probation`. */
    subjectKind: text('subject_kind').notNull(),
    subjectId: uuid('subject_id').notNull(),
    leadDays: integer('lead_days').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('joining_reminders_uq').on(t.subjectKind, t.subjectId, t.leadDays),
    orgIsolation(t.orgId),
  ],
);
