import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';
import { employments, people } from './org-structure';

/*
 * Employee records (WP-12). Everything here hangs off a person (or, for the job facts, off one
 * employment): `people` and `employments` stay as WP-10 made them. Values that change over time
 * (addresses, nominations, statutory identifiers, bank accounts) are effective-dated rows. Aadhaar,
 * PAN, UAN, ESIC and bank account numbers exist only as encrypted envelopes with a keyed blind
 * index and the last four characters; a change to one is a `pending` row until a second person
 * approves it (approval entities `people.identifier_change` and `people.bank_change`).
 * Migration 0013 also holds the guards (no overlapping address rows, nominee totals, no deletes).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);

/** Personal details, one row per person. Personal data: never written to the audit log in full. */
export const personDetails = pgTable(
  'person_details',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    preferredName: text('preferred_name'),
    dateOfBirth: date('date_of_birth'),
    gender: text('gender'),
    maritalStatus: text('marital_status'),
    /** Date of marriage, asked when the marital status is married (onboarding). */
    dateOfMarriage: date('date_of_marriage'),
    bloodGroup: text('blood_group'),
    nationality: text('nationality'),
    personalEmail: text('personal_email'),
    alternatePhone: text('alternate_phone'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('person_details_person_uq').on(t.personId), orgIsolation(t.orgId)],
);

export const addressKind = pgEnum('person_address_kind', ['current', 'permanent']);

/** Addresses: a change is a new row, the old one gets `effective_to`. */
export const personAddresses = pgTable(
  'person_addresses',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    kind: addressKind('kind').notNull(),
    line1: text('line1').notNull(),
    line2: text('line2'),
    city: text('city').notNull(),
    stateCode: text('state_code').notNull(),
    pincode: text('pincode').notNull(),
    country: text('country').notNull().default('IN'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_addresses_person_idx').on(t.personId, t.kind, t.effectiveFrom),
    check(
      'person_addresses_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const familyMembers = pgTable(
  'family_members',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    relation: text('relation').notNull(),
    fullName: text('full_name').notNull(),
    dateOfBirth: date('date_of_birth'),
    isDependent: boolean('is_dependent').notNull().default(false),
    occupation: text('occupation'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('family_members_person_idx').on(t.personId), orgIsolation(t.orgId)],
);

export const nominationType = pgEnum('nomination_type', ['pf', 'gratuity', 'insurance']);

/**
 * One nominee of one nomination type. The shares of the rows in force for a person and type total
 * 100 % (10 000 basis points): checked by the service and by a deferred constraint trigger. A new
 * nomination closes the old rows and opens new ones.
 */
export const nominees = pgTable(
  'person_nominees',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    nominationType: nominationType('nomination_type').notNull(),
    fullName: text('full_name').notNull(),
    relation: text('relation').notNull(),
    dateOfBirth: date('date_of_birth'),
    /** Share in basis points (100 % = 10 000), so thirds can be written without floats. */
    shareBp: integer('share_bp').notNull(),
    /** Guardian of a nominee who is a minor (onboarding nominations). */
    guardianName: text('guardian_name'),
    guardianRelation: text('guardian_relation'),
    guardianAddress: text('guardian_address'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_nominees_person_idx').on(t.personId, t.nominationType),
    check('person_nominees_share_ck', sql`${t.shareBp} between 1 and 10000`),
    check(
      'person_nominees_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const emergencyContacts = pgTable(
  'emergency_contacts',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    fullName: text('full_name').notNull(),
    relation: text('relation').notNull(),
    phone: text('phone').notNull(),
    alternatePhone: text('alternate_phone'),
    priority: integer('priority').notNull().default(1),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('emergency_contacts_person_idx').on(t.personId), orgIsolation(t.orgId)],
);

export const educationRecords = pgTable(
  'education_records',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    level: text('level').notNull(),
    qualification: text('qualification').notNull(),
    institution: text('institution').notNull(),
    boardOrUniversity: text('board_or_university'),
    yearOfPassing: integer('year_of_passing'),
    result: text('result'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('education_records_person_idx').on(t.personId), orgIsolation(t.orgId)],
);

export const priorExperiences = pgTable(
  'prior_experiences',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    employer: text('employer').notNull(),
    designation: text('designation').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date'),
    reasonForLeaving: text('reason_for_leaving'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('prior_experiences_person_idx').on(t.personId),
    check('prior_experiences_dates_ck', sql`${t.toDate} is null or ${t.toDate} >= ${t.fromDate}`),
    orgIsolation(t.orgId),
  ],
);

export const identifierKind = pgEnum('person_identifier_kind', ['aadhaar', 'pan', 'uan', 'esic']);

/**
 * `pending`: proposed, waiting for a second person to approve; `active`: the value in force;
 * `superseded`: replaced by a later approved value; `rejected` / `withdrawn`: never became current.
 */
export const changeStatus = pgEnum('person_change_status', [
  'pending',
  'active',
  'superseded',
  'rejected',
  'withdrawn',
]);

/** Statutory identifiers. The value is only ever stored through `sealSensitive`. */
export const personIdentifiers = pgTable(
  'person_identifiers',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    kind: identifierKind('kind').notNull(),
    valueEnc: text('value_enc').notNull(),
    valueBidx: text('value_bidx').notNull(),
    valueLast4: text('value_last4').notNull(),
    status: changeStatus('status').notNull().default('pending'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    /** The recorded consent an Aadhaar number was collected under (document_consents). */
    consentId: uuid('consent_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_identifiers_person_idx').on(t.personId, t.kind),
    // A value is on file once, for one person (pending or in force): duplicates are found by index.
    uniqueIndex('person_identifiers_value_uq')
      .on(t.orgId, t.kind, t.valueBidx)
      .where(sql`${t.status} in ('pending', 'active')`),
    uniqueIndex('person_identifiers_active_uq')
      .on(t.personId, t.kind)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex('person_identifiers_pending_uq')
      .on(t.personId, t.kind)
      .where(sql`${t.status} = 'pending'`),
    check(
      'person_identifiers_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Salary bank account of a person; the number is sealed like an identifier. */
export const personBankAccounts = pgTable(
  'person_bank_accounts',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    accountHolderName: text('account_holder_name').notNull(),
    bankName: text('bank_name').notNull(),
    branch: text('branch'),
    ifsc: text('ifsc').notNull(),
    /** Nine-digit MICR code of the branch, when the proof shows one. */
    micr: text('micr'),
    accountType: text('account_type').notNull().default('savings'),
    accountEnc: text('account_enc').notNull(),
    accountBidx: text('account_bidx').notNull(),
    accountLast4: text('account_last4').notNull(),
    status: changeStatus('status').notNull().default('pending'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_bank_accounts_person_idx').on(t.personId),
    index('person_bank_accounts_bidx_idx').on(t.orgId, t.accountBidx),
    uniqueIndex('person_bank_accounts_active_uq')
      .on(t.personId)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex('person_bank_accounts_pending_uq')
      .on(t.personId)
      .where(sql`${t.status} = 'pending'`),
    check(
      'person_bank_accounts_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const employmentType = pgEnum('employment_type', [
  'permanent',
  'fixed_term',
  'probation',
  'intern',
  'consultant',
]);

/** Job facts of one employment: employee code, joining, type, confirmation and exit dates. */
export const employmentDetails = pgTable(
  'employment_details',
  {
    id: id(),
    orgId: orgRef(),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id),
    /** Issued once from the `employee_code` number sequence; never reused or renumbered. */
    employeeCode: text('employee_code'),
    dateOfJoining: date('date_of_joining'),
    employmentType: employmentType('employment_type').notNull().default('permanent'),
    confirmationDate: date('confirmation_date'),
    /** When a fixed-term contract ends: what the daily job proposes the exit from. */
    contractEndDate: date('contract_end_date'),
    exitDate: date('exit_date'),
    exitReason: text('exit_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('employment_details_employment_uq').on(t.employmentId),
    uniqueIndex('employment_details_code_uq')
      .on(t.orgId, t.employeeCode)
      .where(sql`${t.employeeCode} is not null`),
    check(
      'employment_details_exit_ck',
      sql`${t.exitDate} is null or ${t.dateOfJoining} is null or ${t.exitDate} >= ${t.dateOfJoining}`,
    ),
    check(
      'employment_details_contract_ck',
      sql`${t.contractEndDate} is null or (${t.employmentType} = 'fixed_term' and (${t.dateOfJoining} is null or ${t.contractEndDate} >= ${t.dateOfJoining}))`,
    ),
    orgIsolation(t.orgId),
  ],
);

/*
 * Additions of WP-17 (onboarding): what the person record lacked for the forms a joiner signs.
 * Same patterns as above: effective-dated rows, numbers only as encrypted envelopes with the last
 * four characters, no hard deletes for the app role (guards in migration 0021).
 */

/** Passport and driving licence: number sealed, expiry kept in clear (it drives reminders). */
export const personIdentityDocuments = pgTable(
  'person_identity_documents',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    /** `passport` or `driving_licence`. */
    kind: text('kind').notNull(),
    numberEnc: text('number_enc').notNull(),
    numberLast4: text('number_last4').notNull(),
    expiryDate: date('expiry_date'),
    issuingCountry: text('issuing_country'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_identity_documents_person_idx').on(t.personId, t.kind),
    uniqueIndex('person_identity_documents_open_uq')
      .on(t.personId, t.kind)
      .where(sql`${t.effectiveTo} is null`),
    check('person_identity_documents_kind_ck', sql`${t.kind} in ('passport', 'driving_licence')`),
    check(
      'person_identity_documents_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Earlier provident fund membership and the international-worker flag (the PF declaration). */
export const personPfHistory = pgTable(
  'person_pf_history',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    previousMember: boolean('previous_member').notNull().default(false),
    /** Earlier PF account (member id), sealed. */
    previousAccountEnc: text('previous_account_enc'),
    previousAccountLast4: text('previous_account_last4'),
    previousEstablishment: text('previous_establishment'),
    dateOfLeaving: date('date_of_leaving'),
    /** Pension scheme certificate number and whether the earlier pension was withdrawn. */
    schemeCertificateNo: text('scheme_certificate_no'),
    pensionWithdrawn: boolean('pension_withdrawn'),
    internationalWorker: boolean('international_worker').notNull().default(false),
    country: text('country'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_pf_history_person_idx').on(t.personId),
    uniqueIndex('person_pf_history_open_uq')
      .on(t.personId)
      .where(sql`${t.effectiveTo} is null`),
    check(
      'person_pf_history_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Family listed for the pension (family pension) or for the ESI declaration. No shares: a list. */
export const personNominationMembers = pgTable(
  'person_nomination_members',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    /** `pension` or `esi`. */
    kind: text('kind').notNull(),
    fullName: text('full_name').notNull(),
    relation: text('relation').notNull(),
    dateOfBirth: date('date_of_birth'),
    residingWithMember: boolean('residing_with_member'),
    residence: text('residence'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_nomination_members_person_idx').on(t.personId, t.kind),
    check('person_nomination_members_kind_ck', sql`${t.kind} in ('pension', 'esi')`),
    check(
      'person_nomination_members_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Two references of a joiner (not the same as emergency contacts). */
export const personReferences = pgTable(
  'person_references',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    fullName: text('full_name').notNull(),
    relationship: text('relationship').notNull(),
    organisation: text('organisation'),
    phone: text('phone').notNull(),
    email: text('email'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [index('person_references_person_idx').on(t.personId), orgIsolation(t.orgId)],
);

/**
 * Declarations of health conditions and of pending legal proceedings. A new declaration is a new
 * row (the latest is in force); the answer and the details are personal data and are never written
 * to the audit log.
 */
export const personDeclarations = pgTable(
  'person_declarations',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    /** `health` or `legal`. */
    kind: text('kind').notNull(),
    hasItems: boolean('has_items').notNull(),
    details: text('details'),
    declaredOn: date('declared_on').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_declarations_person_idx').on(t.personId, t.kind, t.declaredOn),
    check('person_declarations_kind_ck', sql`${t.kind} in ('health', 'legal')`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A person record made before any employment exists (a candidate being onboarded). Such a person
 * stays out of the directory, people search and the command palette until an employment starts.
 */
export const personPreJoining = pgTable(
  'person_pre_joining',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    reason: text('reason').notNull().default('onboarding'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('person_pre_joining_person_uq').on(t.personId), orgIsolation(t.orgId)],
);

export const OVERTIME_CLASS_VALUES = ['eligible', 'exempt'] as const;

/**
 * Whether the working-hours protections cover a person: overtime pay, or comp off only. It is decided
 * person by person on the role's actual duties and wages (a title or grade alone does not decide),
 * proposed with a reason by one user and approved by another, from the start of an attendance period.
 * Rows are never edited once decided (the guard is in the migration); the one decided last answers for
 * the dates it covers.
 */
export const personOvertimeClasses = pgTable(
  'person_overtime_classes',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    overtimeClass: text('overtime_class').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: uuid('decided_by'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('person_overtime_classes_person_idx').on(t.orgId, t.personId, t.effectiveFrom),
    uniqueIndex('person_overtime_classes_pending_uq')
      .on(t.orgId, t.personId)
      .where(sql`${t.status} = 'pending'`),
    check('person_overtime_classes_class_ck', sql`${t.overtimeClass} in ('eligible', 'exempt')`),
    check(
      'person_overtime_classes_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`,
    ),
    orgIsolation(t.orgId),
  ],
);
