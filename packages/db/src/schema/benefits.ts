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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { departments, legalEntities, orgs } from './org';
import { employments, grades, people } from './org-structure';
import { familyMembers } from './people';
import { payrollRuns } from './payroll-run';

/*
 * Benefits and insurance (WP-45).
 *
 * A policy has effective-dated terms (who may be covered, when the employee's share starts, how a part
 * month, unpaid leave and an exit count) and rates by grade and member class, all data, all integer
 * paise. An employee enrols (themselves and dependants) inside a window; a second user approves it; the
 * approval makes the policy's members (effective-dated, for the insurer) and the deduction row payroll
 * reads. Who may read what is enforced in the database too (hand-written policies in the migration):
 * the tables with anyone's dependants, members or claims are read by the person and the benefits
 * administrator only; payroll reads the deduction tables, which hold amounts and dates and nothing else.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);
const paise = (name: string) => bigint(name, { mode: 'bigint' });

export const benefitKind = pgEnum('benefit_kind', ['health', 'accident', 'term']);
export const benefitPolicyStatus = pgEnum('benefit_policy_status', ['draft', 'active', 'closed']);
export const benefitMemberClass = pgEnum('benefit_member_class', [
  'self',
  'spouse',
  'child',
  'parent',
]);
export const benefitEnrolmentStatus = pgEnum('benefit_enrolment_status', [
  'pending',
  'sent_back',
  'approved',
  'rejected',
  'withdrawn',
]);
export const benefitClaimStatus = pgEnum('benefit_claim_status', [
  'intimated',
  'submitted',
  'query',
  'approved',
  'settled',
  'rejected',
  'withdrawn',
]);

/** One row per organisation: how many days each enrolment window stays open. */
export const benefitSettings = pgTable(
  'benefit_settings',
  {
    id: id(),
    orgId: orgRef(),
    joinWindowDays: integer('join_window_days').notNull(),
    renewalWindowDays: integer('renewal_window_days').notNull(),
    eventWindowDays: integer('event_window_days').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('benefit_settings_org_uq').on(t.orgId),
    check(
      'benefit_settings_days_ck',
      sql`${t.joinWindowDays} between 1 and 366 and ${t.renewalWindowDays} between 1 and 366
        and ${t.eventWindowDays} between 1 and 366`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const benefitPolicies = pgTable(
  'benefit_policies',
  {
    id: id(),
    orgId: orgRef(),
    kind: benefitKind('kind').notNull(),
    name: text('name').notNull(),
    insurer: text('insurer').notNull(),
    policyNumber: text('policy_number').notNull(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    status: benefitPolicyStatus('status').notNull().default('draft'),
    /** Null: every legal entity. */
    legalEntityIds: jsonb('legal_entity_ids').$type<string[]>(),
    /** Null: every employment type. */
    employmentTypes: jsonb('employment_types').$type<string[]>(),
    /** Not offered to staff covered by ESI. */
    excludesEsi: boolean('excludes_esi').notNull().default(false),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('benefit_policies_number_uq').on(t.orgId, t.insurer, t.policyNumber, t.periodFrom),
    check('benefit_policies_period_ck', sql`${t.periodTo} >= ${t.periodFrom}`),
    orgIsolation(t.orgId),
  ],
);

export interface CoverRuleData {
  memberClass: 'self' | 'spouse' | 'child' | 'parent';
  minAge: number | null;
  maxAge: number | null;
  maxCount: number | null;
}

/** A policy's terms from a date: who can be covered and how the employee's share is taken. */
export const benefitPolicyVersions = pgTable(
  'benefit_policy_versions',
  {
    id: id(),
    orgId: orgRef(),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => benefitPolicies.id),
    effectiveFrom: date('effective_from').notNull(),
    covers: jsonb('covers').$type<CoverRuleData[]>().notNull(),
    /** cover_month: from the month cover starts, earlier months recovered. approval_month: none of them. */
    deductionStart: text('deduction_start').notNull(),
    /** full_month | daily | first_day */
    partMonth: text('part_month').notNull(),
    /** deduct | pro_rata | waive_if_unpaid */
    unpaidLeave: text('unpaid_leave').notNull(),
    /** exit_date | month_end */
    exitCover: text('exit_cover').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('benefit_policy_versions_uq').on(t.policyId, t.effectiveFrom),
    check(
      'benefit_policy_versions_rules_ck',
      sql`${t.deductionStart} in ('cover_month', 'approval_month')
        and ${t.partMonth} in ('full_month', 'daily', 'first_day')
        and ${t.unpaidLeave} in ('deduct', 'pro_rata', 'waive_if_unpaid')
        and ${t.exitCover} in ('exit_date', 'month_end')`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Sum insured and premium for the whole policy period, by grade (null: every grade) and member class. */
export const benefitPolicyRates = pgTable(
  'benefit_policy_rates',
  {
    id: id(),
    orgId: orgRef(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => benefitPolicyVersions.id),
    gradeId: uuid('grade_id').references(() => grades.id),
    memberClass: benefitMemberClass('member_class').notNull(),
    sumInsuredPaise: paise('sum_insured_paise').notNull(),
    premiumPaise: paise('premium_paise').notNull(),
    /** The employee's part of the premium; the employer bears the rest. */
    employeePaise: paise('employee_paise').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('benefit_policy_rates_version_idx').on(t.versionId),
    check(
      'benefit_policy_rates_money_ck',
      sql`${t.sumInsuredPaise} >= 0 and ${t.premiumPaise} >= 0
        and ${t.employeePaise} between 0 and ${t.premiumPaise}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const benefitDependants = pgTable(
  'benefit_dependants',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    relationship: benefitMemberClass('relationship').notNull(),
    fullName: text('full_name').notNull(),
    dateOfBirth: date('date_of_birth').notNull(),
    /** The entry of the person's family list it was picked from. */
    familyMemberId: uuid('family_member_id').references(() => familyMembers.id),
    proofDocumentId: uuid('proof_document_id'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('benefit_dependants_person_idx').on(t.personId),
    check('benefit_dependants_relationship_ck', sql`${t.relationship} <> 'self'`),
    orgIsolation(t.orgId),
  ],
);

/** A window opened by a life event (with proof) or by HR (with a reason). Joining and renewal are computed. */
export const benefitWindows = pgTable(
  'benefit_windows',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    policyId: uuid('policy_id').references(() => benefitPolicies.id),
    /** life_event | hr */
    reason: text('reason').notNull(),
    /** marriage | birth | death | divorce */
    event: text('event'),
    eventDate: date('event_date'),
    opensOn: date('opens_on').notNull(),
    closesOn: date('closes_on').notNull(),
    note: text('note'),
    proofDocumentId: uuid('proof_document_id'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('benefit_windows_person_idx').on(t.personId, t.closesOn),
    uniqueIndex('benefit_windows_proof_uq')
      .on(t.proofDocumentId)
      .where(sql`${t.reason} = 'life_event'`),
    check('benefit_windows_dates_ck', sql`${t.closesOn} >= ${t.opensOn}`),
    check(
      'benefit_windows_reason_ck',
      sql`(${t.reason} = 'hr' and ${t.note} is not null and ${t.event} is null)
        or (${t.reason} = 'life_event' and ${t.event} in ('marriage', 'birth', 'death', 'divorce')
          and ${t.eventDate} is not null and ${t.proofDocumentId} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const benefitEnrolments = pgTable(
  'benefit_enrolments',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    departmentId: uuid('department_id').references(() => departments.id),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => benefitPolicies.id),
    versionId: uuid('version_id')
      .notNull()
      .references(() => benefitPolicyVersions.id),
    /** joining | renewal | life_event | hr */
    windowReason: text('window_reason').notNull(),
    windowId: uuid('window_id').references(() => benefitWindows.id),
    status: benefitEnrolmentStatus('status').notNull().default('pending'),
    /**
     * Why HR must look before approving: esi_unknown (whether ESI covers the person is not known) or
     * esi_check_failed (payroll could not be asked).
     */
    holdReason: text('hold_reason'),
    /** The date the cover (or the change) takes effect. */
    effectiveFrom: date('effective_from').notNull(),
    annualPremiumPaise: paise('annual_premium_paise').notNull(),
    annualEmployeePaise: paise('annual_employee_paise').notNull(),
    /** The share being paid before this enrolment (0 for a first one). */
    previousEmployeePaise: paise('previous_employee_paise').notNull(),
    /** Set where this record asks to write off a leaver's unpaid share (nothing else changes). */
    writeOffPaise: paise('write_off_paise'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: uuid('decided_by'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('benefit_enrolments_person_idx').on(t.personId),
    uniqueIndex('benefit_enrolments_open_uq')
      .on(t.personId, t.policyId)
      .where(sql`${t.status} in ('pending', 'sent_back')`),
    check(
      'benefit_enrolments_approver_ck',
      sql`${t.status} <> 'approved'
        or (${t.decidedBy} is not null and ${t.decidedBy} is distinct from ${t.createdBy})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Who an enrolment asks to cover, with the figures the person confirmed. */
export const benefitEnrolmentMembers = pgTable(
  'benefit_enrolment_members',
  {
    id: id(),
    orgId: orgRef(),
    enrolmentId: uuid('enrolment_id')
      .notNull()
      .references(() => benefitEnrolments.id),
    personId: personRef(),
    /** Null: the employee. */
    dependantId: uuid('dependant_id').references(() => benefitDependants.id),
    memberClass: benefitMemberClass('member_class').notNull(),
    fullName: text('full_name').notNull(),
    dateOfBirth: date('date_of_birth'),
    sumInsuredPaise: paise('sum_insured_paise').notNull(),
    premiumPaise: paise('premium_paise').notNull(),
    employeePaise: paise('employee_paise').notNull(),
    ...timestamps(),
  },
  (t) => [index('benefit_enrolment_members_idx').on(t.enrolmentId), orgIsolation(t.orgId)],
);

/** A covered member of a policy, effective-dated: what the insurer is told. */
export const benefitMembers = pgTable(
  'benefit_members',
  {
    id: id(),
    orgId: orgRef(),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => benefitPolicies.id),
    personId: personRef(),
    dependantId: uuid('dependant_id').references(() => benefitDependants.id),
    memberClass: benefitMemberClass('member_class').notNull(),
    memberNumber: text('member_number').notNull(),
    fullName: text('full_name').notNull(),
    dateOfBirth: date('date_of_birth'),
    sumInsuredPaise: paise('sum_insured_paise').notNull(),
    coverFrom: date('cover_from').notNull(),
    coverTo: date('cover_to'),
    addedByEnrolmentId: uuid('added_by_enrolment_id')
      .notNull()
      .references(() => benefitEnrolments.id),
    endedByEnrolmentId: uuid('ended_by_enrolment_id').references(() => benefitEnrolments.id),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('benefit_members_person_idx').on(t.personId),
    index('benefit_members_policy_idx').on(t.policyId, t.memberNumber),
    check(
      'benefit_members_dates_ck',
      sql`${t.coverTo} is null or ${t.coverTo} >= ${t.coverFrom} - 1`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const benefitCards = pgTable(
  'benefit_cards',
  {
    id: id(),
    orgId: orgRef(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => benefitMembers.id),
    personId: personRef(),
    documentId: uuid('document_id').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('benefit_cards_member_idx').on(t.memberId), orgIsolation(t.orgId)],
);

/** A claim's status only: no adjudication and no diagnosis. */
export const benefitClaims = pgTable(
  'benefit_claims',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => benefitMembers.id),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => benefitPolicies.id),
    /** cashless | reimbursement */
    mode: text('mode').notNull(),
    hospital: text('hospital').notNull(),
    admittedOn: date('admitted_on').notNull(),
    dischargedOn: date('discharged_on'),
    claimedPaise: paise('claimed_paise').notNull(),
    approvedPaise: paise('approved_paise'),
    settledPaise: paise('settled_paise'),
    status: benefitClaimStatus('status').notNull().default('intimated'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('benefit_claims_person_idx').on(t.personId),
    check('benefit_claims_mode_ck', sql`${t.mode} in ('cashless', 'reimbursement')`),
    check(
      'benefit_claims_money_ck',
      sql`${t.claimedPaise} >= 0 and coalesce(${t.approvedPaise}, 0) >= 0
        and coalesce(${t.settledPaise}, 0) >= 0`,
    ),
    check(
      'benefit_claims_dates_ck',
      sql`${t.dischargedOn} is null or ${t.dischargedOn} >= ${t.admittedOn}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const benefitClaimEvents = pgTable(
  'benefit_claim_events',
  {
    id: id(),
    orgId: orgRef(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => benefitClaims.id),
    personId: personRef(),
    status: benefitClaimStatus('status').notNull(),
    onDate: date('on_date').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('benefit_claim_events_idx').on(t.claimId), orgIsolation(t.orgId)],
);

/** What payroll takes: the yearly share, the dates and the rules. No member, dependant or claim. */
export const benefitDeductions = pgTable(
  'benefit_deductions',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => benefitPolicies.id),
    enrolmentId: uuid('enrolment_id')
      .notNull()
      .references(() => benefitEnrolments.id),
    kind: benefitKind('kind').notNull(),
    annualEmployeePaise: paise('annual_employee_paise').notNull(),
    /** The policy period the yearly share is spread over. */
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date'),
    approvedOn: date('approved_on').notNull(),
    deductionStart: text('deduction_start').notNull(),
    partMonth: text('part_month').notNull(),
    unpaidLeave: text('unpaid_leave').notNull(),
    exitCover: text('exit_cover').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('benefit_deductions_person_idx').on(t.personId, t.policyId),
    check('benefit_deductions_money_ck', sql`${t.annualEmployeePaise} >= 0`),
    orgIsolation(t.orgId),
  ],
);

/**
 * What locked runs billed and took, per cover month, and what was written off. Appended only. The
 * first row of a month carries what it was billed; a part not taken is taken by a later run in a
 * further row (billed nothing). A month is owed while its billed total is more than what was taken
 * and written off. A row is a run's, or an approved write-off's.
 */
export const benefitPremiumRecoveries = pgTable(
  'benefit_premium_recoveries',
  {
    id: id(),
    orgId: orgRef(),
    deductionId: uuid('deduction_id')
      .notNull()
      .references(() => benefitDeductions.id),
    personId: personRef(),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => benefitPolicies.id),
    /** First day of the month of cover paid for. */
    month: date('month').notNull(),
    runId: uuid('run_id').references(() => payrollRuns.id),
    enrolmentId: uuid('enrolment_id').references(() => benefitEnrolments.id),
    billedPaise: paise('billed_paise').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    writtenOffPaise: paise('written_off_paise')
      .notNull()
      .default(sql`0`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('benefit_premium_recoveries_month_uq').on(t.personId, t.policyId, t.month, t.runId),
    check(
      'benefit_premium_recoveries_money_ck',
      sql`${t.billedPaise} >= 0 and ${t.amountPaise} >= 0 and ${t.writtenOffPaise} >= 0`,
    ),
    check(
      'benefit_premium_recoveries_source_ck',
      sql`(${t.runId} is not null and ${t.enrolmentId} is null and ${t.writtenOffPaise} = 0)
        or (${t.runId} is null and ${t.enrolmentId} is not null and ${t.amountPaise} = 0)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * The last answer to whether ESI covers a person: from a locked run, or worked out when their
 * enrolment was approved. `changedOn` is set when the answer changed for a member of a policy not
 * offered to staff under ESI, until HR decides; cover is never ended on its own.
 */
export const benefitEsiCover = pgTable(
  'benefit_esi_cover',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    covered: boolean('covered').notNull(),
    asOf: date('as_of').notNull(),
    changedOn: date('changed_on'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [uniqueIndex('benefit_esi_cover_person_uq').on(t.personId), orgIsolation(t.orgId)],
);

/** One list of additions and deletions sent to an insurer, kept as it was. */
export const benefitEndorsements = pgTable(
  'benefit_endorsements',
  {
    id: id(),
    orgId: orgRef(),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => benefitPolicies.id),
    number: integer('number').notNull(),
    generatedOn: date('generated_on').notNull(),
    additions: integer('additions').notNull(),
    deletions: integer('deletions').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('benefit_endorsements_number_uq').on(t.policyId, t.number),
    orgIsolation(t.orgId),
  ],
);

export const benefitEndorsementLines = pgTable(
  'benefit_endorsement_lines',
  {
    id: id(),
    orgId: orgRef(),
    endorsementId: uuid('endorsement_id')
      .notNull()
      .references(() => benefitEndorsements.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => benefitMembers.id),
    personId: personRef(),
    /** add | delete */
    action: text('action').notNull(),
    effectiveDate: date('effective_date').notNull(),
    employeeCode: text('employee_code'),
    memberNumber: text('member_number').notNull(),
    fullName: text('full_name').notNull(),
    memberClass: benefitMemberClass('member_class').notNull(),
    dateOfBirth: date('date_of_birth'),
    sumInsuredPaise: paise('sum_insured_paise').notNull(),
  },
  (t) => [
    index('benefit_endorsement_lines_idx').on(t.endorsementId),
    index('benefit_endorsement_lines_member_idx').on(t.memberId),
    check('benefit_endorsement_lines_action_ck', sql`${t.action} in ('add', 'delete')`),
    orgIsolation(t.orgId),
  ],
);
