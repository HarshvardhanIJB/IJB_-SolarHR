import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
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
import { documents } from './documents';
import { departments, legalEntities, locations, orgs } from './org';
import {
  costCentres,
  designations,
  grades,
  people,
  positionChangeRequests,
  positions,
} from './org-structure';

/*
 * Recruitment (WP-13): requisitions, openings, the job description library, sources and
 * applications. A requisition is always for a position (seat). An opening exists only for an
 * approved requisition. Money is bigint paise. Applicant phone and e-mail are personal data.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

export const requisitionState = pgEnum('requisition_state', [
  'draft',
  'submitted',
  'approved',
  'rejected',
  'on_hold',
  'cancelled',
  'filled',
  'closed',
]);

export const requisitionReason = pgEnum('requisition_reason', ['new_seat', 'replacement']);

/** REC-01 A request to hire into one seat. The seat's attributes are copied from the position. */
export const requisitions = pgTable(
  'requisitions',
  {
    id: id(),
    orgId: orgRef(),
    /** `REQ/DHE/26-27/0001`, from the numbering format for kind `requisition`. */
    number: text('number').notNull(),
    /** Null only while a proposed new seat waits for its own approval (see `proposedSeat`). */
    positionId: uuid('position_id').references(() => positions.id),
    /** The position change request that creates a proposed new seat. */
    positionChangeRequestId: uuid('position_change_request_id').references(
      () => positionChangeRequests.id,
    ),
    proposedSeat: jsonb('proposed_seat').$type<Record<string, unknown>>(),
    state: requisitionState('state').notNull().default('draft'),
    reason: requisitionReason('reason').notNull(),
    /** Replacement: who left (a person from the organisation records) and when, where known. */
    replacesPersonId: uuid('replaces_person_id').references(() => people.id),
    replacedLeftOn: date('replaced_left_on'),
    title: text('title').notNull(),
    designationId: uuid('designation_id').references(() => designations.id),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    gradeId: uuid('grade_id')
      .notNull()
      .references(() => grades.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    locationId: uuid('location_id').references(() => locations.id),
    costCentreId: uuid('cost_centre_id').references(() => costCentres.id),
    /** Declared pay range per year, integer paise. A grade band check plugs in later. */
    budgetMinPaise: bigint('budget_min_paise', { mode: 'bigint' }).notNull(),
    budgetMaxPaise: bigint('budget_max_paise', { mode: 'bigint' }).notNull(),
    targetJoinDate: date('target_join_date').notNull(),
    justification: text('justification').notNull(),
    hiringManagerUserId: uuid('hiring_manager_user_id').references(() => users.id),
    recruiterUserId: uuid('recruiter_user_id').references(() => users.id),
    /** The comment of the last "send back for changes" (cleared on resubmission). */
    returnedComment: text('returned_comment'),
    closeReason: text('close_reason'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('requisitions_org_number_uq').on(t.orgId, t.number),
    // One open requisition per seat at a time.
    uniqueIndex('requisitions_one_open_per_seat_uq')
      .on(t.orgId, t.positionId)
      .where(
        sql`${t.positionId} is not null and ${t.state} in ('draft','submitted','approved','on_hold')`,
      ),
    index('requisitions_state_idx').on(t.orgId, t.state),
    index('requisitions_department_idx').on(t.orgId, t.departmentId),
    check(
      'requisitions_budget_ck',
      sql`${t.budgetMinPaise} >= 0 and ${t.budgetMaxPaise} >= ${t.budgetMinPaise}`,
    ),
    check(
      'requisitions_seat_ck',
      sql`${t.positionId} is not null or ${t.positionChangeRequestId} is not null or ${t.proposedSeat} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** REC-02 Job description library: a reusable template per role, versioned and append-only. */
export const jdTemplates = pgTable(
  'jd_templates',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    designationId: uuid('designation_id').references(() => designations.id),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('jd_templates_org_name_uq').on(t.orgId, t.name), orgIsolation(t.orgId)],
);

export const jdTemplateVersions = pgTable(
  'jd_template_versions',
  {
    id: id(),
    orgId: orgRef(),
    templateId: uuid('template_id')
      .notNull()
      .references(() => jdTemplates.id),
    version: integer('version').notNull(),
    summary: text('summary').notNull(),
    responsibilities: jsonb('responsibilities').$type<string[]>().notNull().default([]),
    requirements: text('requirements'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('jd_template_versions_uq').on(t.templateId, t.version), orgIsolation(t.orgId)],
);

export const openingStatus = pgEnum('opening_status', [
  'draft',
  'published',
  'unpublished',
  'closed',
]);

export const openingEmploymentType = pgEnum('opening_employment_type', [
  'full_time',
  'part_time',
  'contract',
  'internship',
]);

/** REC-02 What candidates see. One opening per approved requisition. */
export const jobOpenings = pgTable(
  'job_openings',
  {
    id: id(),
    orgId: orgRef(),
    requisitionId: uuid('requisition_id')
      .notNull()
      .references(() => requisitions.id),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id),
    /** Scope columns, copied from the requisition. */
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    /** Stable, readable URL part; set at first publication and never changed. */
    slug: text('slug'),
    status: openingStatus('status').notNull().default('draft'),
    publicTitle: text('public_title').notNull(),
    summary: text('summary').notNull(),
    /** The job description exactly as published (a copy of one library or position version). */
    jdSource: text('jd_source'),
    jdTemplateVersionId: uuid('jd_template_version_id').references(() => jdTemplateVersions.id),
    jdSummary: text('jd_summary').notNull().default(''),
    jdResponsibilities: jsonb('jd_responsibilities').$type<string[]>().notNull().default([]),
    jdRequirements: text('jd_requirements'),
    keyRequirements: jsonb('key_requirements').$type<string[]>().notNull().default([]),
    locationId: uuid('location_id').references(() => locations.id),
    locationLabel: text('location_label').notNull(),
    employmentType: openingEmploymentType('employment_type').notNull().default('full_time'),
    experienceMinYears: integer('experience_min_years'),
    experienceMaxYears: integer('experience_max_years'),
    closesOn: date('closes_on'),
    /** Off by default. The pay text is typed for candidates; the internal budget is never shown. */
    showPay: boolean('show_pay').notNull().default(false),
    payText: text('pay_text'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publishedBy: uuid('published_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closeReason: text('close_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('job_openings_requisition_uq').on(t.requisitionId),
    uniqueIndex('job_openings_slug_uq')
      .on(t.orgId, t.slug)
      .where(sql`${t.slug} is not null`),
    index('job_openings_status_idx').on(t.orgId, t.status),
    check(
      'job_openings_experience_ck',
      sql`${t.experienceMinYears} is null or ${t.experienceMaxYears} is null or ${t.experienceMaxYears} >= ${t.experienceMinYears}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** REC-04 Source types are data: career page, referral, agency, job board, walk-in, internal move. */
export const sourceTypes = pgTable(
  'recruitment_source_types',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [unique('recruitment_source_types_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);

/** REC-04 Recruitment agencies with their fee terms. */
export const agencies = pgTable(
  'recruitment_agencies',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    contactName: text('contact_name'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    feeTerms: text('fee_terms'),
    /** Percentage of annual pay, e.g. 8.33. At most one of the two fee figures is used. */
    feePercent: numeric('fee_percent', { precision: 5, scale: 2 }),
    feeFixedPaise: bigint('fee_fixed_paise', { mode: 'bigint' }),
    agreementFrom: date('agreement_from'),
    agreementTo: date('agreement_to'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('recruitment_agencies_name_uq').on(t.orgId, t.name),
    check(
      'recruitment_agencies_fee_ck',
      sql`(${t.feePercent} is null or ${t.feePercent} between 0 and 100) and (${t.feeFixedPaise} is null or ${t.feeFixedPaise} >= 0)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** REC-03/04 A named link into one opening (a job board, a referrer): `/careers/<slug>?src=<ref>`. */
export const trackingLinks = pgTable(
  'opening_tracking_links',
  {
    id: id(),
    orgId: orgRef(),
    openingId: uuid('opening_id')
      .notNull()
      .references(() => jobOpenings.id),
    sourceTypeId: uuid('source_type_id')
      .notNull()
      .references(() => sourceTypes.id),
    label: text('label').notNull(),
    ref: text('ref').notNull(),
    referrerPersonId: uuid('referrer_person_id').references(() => people.id),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('opening_tracking_links_ref_uq').on(t.orgId, t.ref),
    unique('opening_tracking_links_label_uq').on(t.openingId, t.label),
    orgIsolation(t.orgId),
  ],
);

/**
 * REC-03 One application. Holds the applicant's own details (WP-14 links people to profiles
 * later). `candidateUserId` is the verified candidate account, null only for staff-entered
 * walk-in and internal-move applications.
 */
export const applications = pgTable(
  'applications',
  {
    id: id(),
    orgId: orgRef(),
    /** `APP/26-27/0001` */
    number: text('number').notNull(),
    openingId: uuid('opening_id')
      .notNull()
      .references(() => jobOpenings.id),
    requisitionId: uuid('requisition_id')
      .notNull()
      .references(() => requisitions.id),
    /** Scope columns, copied from the opening. */
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    candidateUserId: uuid('candidate_user_id').references(() => users.id),
    fullName: text('full_name').notNull(),
    /** Personal data: E.164, masked for staff without `recruitment.application.contact.read`. */
    phone: text('phone').notNull(),
    email: text('email'),
    totalExperienceYears: numeric('total_experience_years', { precision: 4, scale: 1 }),
    currentLocation: text('current_location'),
    noticePeriodDays: integer('notice_period_days'),
    solarExperience: boolean('solar_experience'),
    solarExperienceYears: numeric('solar_experience_years', { precision: 4, scale: 1 }),
    experienceSummary: text('experience_summary'),
    extraAnswers: jsonb('extra_answers').$type<Record<string, unknown>>().notNull().default({}),
    resumeDocumentId: uuid('resume_document_id').references(() => documents.id),
    sourceTypeId: uuid('source_type_id')
      .notNull()
      .references(() => sourceTypes.id),
    trackingLinkId: uuid('tracking_link_id').references(() => trackingLinks.id),
    trackingRef: text('tracking_ref'),
    agencyId: uuid('agency_id').references(() => agencies.id),
    /** Set when HR entered the application for the person. */
    enteredByUserId: uuid('entered_by_user_id').references(() => users.id),
    consentPurpose: text('consent_purpose').notNull(),
    consentText: text('consent_text').notNull(),
    consentVersion: text('consent_version').notNull(),
    /** `portal` (ticked by the candidate) or how staff obtained it: `paper`, `verbal`, `email`. */
    consentMethod: text('consent_method').notNull(),
    consentedAt: timestamp('consented_at', { withTimezone: true }).notNull(),
    /** New here; the hiring pipeline package (WP-14) owns every later status. */
    status: text('status').notNull().default('new'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('applications_org_number_uq').on(t.orgId, t.number),
    // A candidate applies once to an opening; a phone number applies once too (staff entries).
    uniqueIndex('applications_candidate_opening_uq')
      .on(t.openingId, t.candidateUserId)
      .where(sql`${t.candidateUserId} is not null`),
    unique('applications_phone_opening_uq').on(t.openingId, t.phone),
    index('applications_opening_idx').on(t.orgId, t.openingId, t.submittedAt),
    index('applications_candidate_idx').on(t.orgId, t.candidateUserId),
    orgIsolation(t.orgId),
  ],
);

export const referralRewardState = pgEnum('referral_reward_state', [
  'eligible',
  'due',
  'paid',
  'not_applicable',
]);

/** REC-04 The referring employee and the reward's progress. Paying it is a later package. */
export const applicationReferrals = pgTable(
  'application_referrals',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id),
    referrerPersonId: uuid('referrer_person_id')
      .notNull()
      .references(() => people.id),
    rewardState: referralRewardState('reward_state').notNull().default('eligible'),
    eligibleOn: date('eligible_on'),
    dueOn: date('due_on'),
    paidOn: date('paid_on'),
    note: text('note'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('application_referrals_application_uq').on(t.applicationId),
    orgIsolation(t.orgId),
  ],
);

/**
 * REC-14 What hiring a seat cost: an agency fee, a job board, a referral bonus. A record for the
 * figures, not a payment. Entries are never edited or deleted; a wrong one is voided with a reason.
 */
export const requisitionCosts = pgTable(
  'requisition_costs',
  {
    id: id(),
    orgId: orgRef(),
    requisitionId: uuid('requisition_id')
      .notNull()
      .references(() => requisitions.id, { onDelete: 'restrict' }),
    kind: text('kind').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    incurredOn: date('incurred_on').notNull(),
    note: text('note'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: uuid('voided_by'),
    voidReason: text('void_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('requisition_costs_requisition_idx').on(t.orgId, t.requisitionId),
    check(
      'requisition_costs_kind_ck',
      sql`${t.kind} in ('agency_fee','job_board','referral_bonus')`,
    ),
    check('requisition_costs_amount_ck', sql`${t.amountPaise} > 0`),
    check(
      'requisition_costs_void_ck',
      sql`(${t.voidedAt} is null) = (${t.voidReason} is null) and (${t.voidedAt} is null) = (${t.voidedBy} is null)`,
    ),
    orgIsolation(t.orgId),
  ],
);
