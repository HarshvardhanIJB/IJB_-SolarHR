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
import { grades, people, positions } from './org-structure';
import { candidates } from './pipeline';
import { applications } from './recruitment';
import { users } from './auth';

/*
 * Onboarding (WP-17): what happens between an accepted offer and the joining day. A case belongs to
 * one application; it holds items (one per document of the checklist, one per section of data) each
 * with its own status. The candidate's data itself is written to the person record (people tables);
 * only what belongs to onboarding alone lives here: the case, items and their history, checklist
 * definitions (effective-dated data), wordings of consents, tax and insurance choices, and the
 * statutory forms with their signatures. Sensitive values (tax amounts, drafts of identity numbers)
 * exist only as encrypted envelopes. History rows are written once and never changed.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

export const CASE_STATUSES = ['open', 'in_review', 'verified', 'cancelled'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const ITEM_STATUSES = [
  'not_started',
  'in_progress',
  'submitted',
  'accepted',
  'rejected',
  'to_follow',
] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const FORM_KINDS = [
  'pf_declaration',
  'pf_nomination',
  'gratuity_nomination',
  'esi_declaration',
] as const;
export type FormKind = (typeof FORM_KINDS)[number];

/** Organisation-wide settings of onboarding (data, read at each use). */
export const onboardingSettings = pgTable(
  'onboarding_settings',
  {
    id: id(),
    orgId: orgRef(),
    /** A mandatory document marked "to follow" is due this many days after joining. */
    toFollowDays: integer('to_follow_days').notNull(),
    /** The case is due this many days before the joining date. */
    dueDaysBeforeJoining: integer('due_days_before_joining').notNull(),
    /** Days before a to-follow due date on which the candidate and HR are reminded. */
    reminderDays: integer('reminder_days').array().notNull(),
    /** The month a financial year starts in (4 = April): "joining part-way through a year". */
    fyStartMonth: integer('fy_start_month').notNull(),
    /** The statutory layouts the company's lawyer has confirmed; the others print as drafts. */
    confirmedForms: text('confirmed_forms').array().notNull().default([]),
    /** A nominee younger than this at the date of nomination needs a guardian. */
    minorAgeYears: integer('minor_age_years').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_settings_org_uq').on(t.orgId),
    check('onboarding_settings_fy_ck', sql`${t.fyStartMonth} between 1 and 12`),
    orgIsolation(t.orgId),
  ],
);

/**
 * One document of the checklist. A change is a new row from a date; the old one gets `effective_to`.
 * `conditions` is a list of `{ fact, op, value }` the case facts are checked against (see the
 * module's `applicability.ts`); no conditions means the item applies to everybody.
 */
export const onboardingChecklistItems = pgTable(
  'onboarding_checklist_items',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    /** Why the company asks for it, in the candidate's words. */
    hint: text('hint').notNull().default(''),
    category: text('category').notNull().default('other'),
    /** The section of data this document proves (for example `identity`): the desk shows them side by side. */
    relatesTo: text('relates_to'),
    mandatory: boolean('mandatory').notNull().default(true),
    /** Document type of the document store the upload is filed under. */
    documentTypeKey: text('document_type_key').notNull(),
    /** Accepted kinds: `pdf`, `image`. */
    fileKinds: text('file_kinds').array().notNull(),
    /** HR must see the original (the desk records "original seen"). */
    originalRequired: boolean('original_required').notNull().default(false),
    /** A mandatory item may be marked "to follow" with a due date after joining. */
    toFollowAllowed: boolean('to_follow_allowed').notNull().default(false),
    conditions: jsonb('conditions').$type<unknown[]>().notNull().default([]),
    sortOrder: integer('sort_order').notNull().default(0),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_checklist_items_key_from_uq').on(t.orgId, t.key, t.effectiveFrom),
    index('onboarding_checklist_items_lookup_idx').on(t.orgId, t.key, t.effectiveTo),
    check(
      'onboarding_checklist_items_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The wording of a consent or notice, by version. What a candidate agreed to can be read again. */
export const onboardingWordings = pgTable(
  'onboarding_wordings',
  {
    id: id(),
    orgId: orgRef(),
    /** `background_verification`, `data_protection` or `aadhaar`. */
    kind: text('kind').notNull(),
    version: text('version').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_wordings_version_uq').on(t.orgId, t.kind, t.version),
    orgIsolation(t.orgId),
  ],
);

/** Heads of the investment declaration, as data. Which regimes allow a head is data too. */
export const onboardingTaxHeads = pgTable(
  'onboarding_tax_heads',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    hint: text('hint').notNull().default(''),
    /** Regime keys (as the income tax pack names them) the head is declared under. */
    regimes: text('regimes').array().notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_tax_heads_key_from_uq').on(t.orgId, t.key, t.effectiveFrom),
    orgIsolation(t.orgId),
  ],
);

/** Who may be covered by the health insurance, as data (a relation, an age limit, a head count). */
export const onboardingInsuranceRules = pgTable(
  'onboarding_insurance_rules',
  {
    id: id(),
    orgId: orgRef(),
    /** Relation as written on the family record (`spouse`, `child`, `parent`, …). */
    relation: text('relation').notNull(),
    label: text('label').notNull(),
    maxAgeYears: integer('max_age_years'),
    maxCount: integer('max_count'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_insurance_rules_uq').on(t.orgId, t.relation, t.effectiveFrom),
    orgIsolation(t.orgId),
  ],
);

/** One onboarding case per application. Scope columns are copied from the offer's seat. */
export const onboardingCases = pgTable(
  'onboarding_cases',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    offerId: uuid('offer_id').notNull(),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id),
    /** The candidate's account: the only account that may open the case as the candidate. */
    candidateUserId: uuid('candidate_user_id').references(() => users.id),
    /** The person record that becomes the employee's record at joining (no employment yet). */
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id),
    gradeId: uuid('grade_id')
      .notNull()
      .references(() => grades.id),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    locationId: uuid('location_id').references(() => locations.id),
    stateCode: text('state_code'),
    joiningDate: date('joining_date').notNull(),
    dueDate: date('due_date').notNull(),
    /** Facts the checklist conditions read (grade, entity, state, place kind, ESI, mid-year). */
    facts: jsonb('facts').$type<Record<string, unknown>>().notNull(),
    /** The candidate's answer to "is this your first job?" (null until answered). */
    firstJob: boolean('first_job'),
    status: text('status').notNull().default('open'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verifiedBy: uuid('verified_by'),
    /** Why HR reopened the case, shown to the candidate. */
    reopenReason: text('reopen_reason'),
    openedBy: text('opened_by').notNull().default('offer_accepted'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_cases_application_uq').on(t.applicationId),
    uniqueIndex('onboarding_cases_person_uq').on(t.personId),
    index('onboarding_cases_status_idx').on(t.orgId, t.status),
    index('onboarding_cases_user_idx').on(t.orgId, t.candidateUserId),
    check('onboarding_cases_status_ck', sql.raw(`"status" in (${list(CASE_STATUSES)})`)),
    orgIsolation(t.orgId),
  ],
);

/** One thing to give or check: a document of the checklist, or a section of data. */
export const onboardingItems = pgTable(
  'onboarding_items',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    /** `document` or `section`. */
    kind: text('kind').notNull(),
    key: text('key').notNull(),
    /** The step of the candidate's guided flow the item sits in. */
    step: text('step').notNull(),
    label: text('label').notNull(),
    hint: text('hint').notNull().default(''),
    checklistItemId: uuid('checklist_item_id').references(() => onboardingChecklistItems.id),
    documentTypeKey: text('document_type_key'),
    relatesTo: text('relates_to'),
    fileKinds: text('file_kinds').array(),
    status: text('status').notNull().default('not_started'),
    mandatory: boolean('mandatory').notNull().default(true),
    originalRequired: boolean('original_required').notNull().default(false),
    originalSeenAt: timestamp('original_seen_at', { withTimezone: true }),
    originalSeenBy: uuid('original_seen_by'),
    toFollowAllowed: boolean('to_follow_allowed').notNull().default(false),
    toFollowDue: date('to_follow_due'),
    /** Whether HR decides the item. Consents are recorded, not decided. */
    needsReview: boolean('needs_review').notNull().default(true),
    /** Who last entered or submitted it, and whether it was HR on the candidate's behalf. */
    enteredBy: uuid('entered_by'),
    enteredVia: text('entered_via'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    /** The reason of the latest rejection or reopening, shown to the candidate. */
    returnReason: text('return_reason'),
    /** A sealed draft of values that are only applied at submission (identity numbers, bank). */
    draftEnc: text('draft_enc'),
    draftMeta: jsonb('draft_meta').$type<Record<string, unknown>>(),
    /** Fingerprint of what was submitted, so a change after signing is noticed. */
    submittedHash: text('submitted_hash'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_items_case_key_uq').on(t.caseId, t.key),
    index('onboarding_items_status_idx').on(t.orgId, t.status),
    index('onboarding_items_follow_idx').on(t.orgId, t.toFollowDue),
    check('onboarding_items_kind_ck', sql`${t.kind} in ('document', 'section')`),
    check('onboarding_items_status_ck', sql.raw(`"status" in (${list(ITEM_STATUSES)})`)),
    orgIsolation(t.orgId),
  ],
);

/** What happened to an item or to the case, once written never changed. */
export const onboardingEvents = pgTable(
  'onboarding_events',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id').references(() => onboardingItems.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    actorId: uuid('actor_id'),
    /** `candidate`, `hr` or `system`. */
    actorKind: text('actor_kind').notNull(),
    reason: text('reason'),
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('onboarding_events_case_idx').on(t.caseId, t.createdAt), orgIsolation(t.orgId)],
);

/** Documents filed against an item (the files live in the document store). */
export const onboardingItemDocuments = pgTable(
  'onboarding_item_documents',
  {
    id: id(),
    orgId: orgRef(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => onboardingItems.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    addedBy: uuid('added_by'),
    addedVia: text('added_via').notNull().default('candidate'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('onboarding_item_documents_uq').on(t.itemId, t.documentId),
    orgIsolation(t.orgId),
  ],
);

/** Consent given at onboarding, with the wording version and the time. */
export const onboardingConsents = pgTable(
  'onboarding_consents',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    wordingId: uuid('wording_id')
      .notNull()
      .references(() => onboardingWordings.id),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
    recordedBy: uuid('recorded_by'),
    /** `candidate` (their own tick) or `hr` (on their behalf, assisted mode). */
    via: text('via').notNull().default('candidate'),
  },
  (t) => [
    uniqueIndex('onboarding_consents_case_kind_uq').on(t.caseId, t.kind),
    orgIsolation(t.orgId),
  ],
);

/**
 * A statutory declaration generated from a core template for the candidate to sign. A new
 * generation (the data changed, or HR reopened) supersedes the old one; the latest is the form.
 */
export const onboardingForms = pgTable(
  'onboarding_forms',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => onboardingItems.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    /** Fingerprint of the data merged into the form. */
    dataHash: text('data_hash').notNull(),
    /** The merge data, sealed: the worker makes the PDF from it. */
    dataEnc: text('data_enc').notNull(),
    renderState: text('render_state').notNull().default('queued'),
    renderAttempts: integer('render_attempts').notNull().default(0),
    documentId: uuid('document_id').references(() => documents.id),
    signingRequestId: uuid('signing_request_id').references(() => signingRequests.id),
    /** `unsigned`, `signed` (e-signed by the candidate) or `paper` (HR recorded a paper form). */
    signState: text('sign_state').notNull().default('unsigned'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    paperRecordedBy: uuid('paper_recorded_by'),
    superseded: boolean('superseded').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index('onboarding_forms_case_idx').on(t.caseId, t.kind),
    check('onboarding_forms_kind_ck', sql.raw(`"kind" in (${list(FORM_KINDS)})`)),
    check(
      'onboarding_forms_render_ck',
      sql`${t.renderState} in ('queued', 'rendering', 'ready', 'failed')`,
    ),
    check('onboarding_forms_sign_ck', sql`${t.signState} in ('unsigned', 'signed', 'paper')`),
    orgIsolation(t.orgId),
  ],
);

/** Regime and declared amounts. Amounts are paise, sealed as one envelope per group (never in clear). */
export const onboardingTax = pgTable(
  'onboarding_tax',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    regime: text('regime'),
    regimeAsOf: date('regime_as_of'),
    /** Sealed JSON `{ [headKey]: paise }`. */
    headsEnc: text('heads_enc'),
    /** Whether the candidate has income from an earlier employer this year. */
    hasPreviousEmployer: boolean('has_previous_employer'),
    /** Sealed JSON `{ income, taxDeducted }` in paise. */
    previousEnc: text('previous_enc'),
    previousEmployerName: text('previous_employer_name'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('onboarding_tax_case_uq').on(t.caseId), orgIsolation(t.orgId)],
);

/** Health insurance choice: who among the family is covered, and the nominee. No policy, no premium. */
export const onboardingInsurance = pgTable(
  'onboarding_insurance',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    coveredFamilyIds: uuid('covered_family_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    coverSelf: boolean('cover_self').notNull().default(true),
    nomineeFamilyId: uuid('nominee_family_id'),
    nomineeName: text('nominee_name'),
    nomineeRelation: text('nominee_relation'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('onboarding_insurance_case_uq').on(t.caseId), orgIsolation(t.orgId)],
);

/** Reminders sent for a to-follow document (one per item and lead time and audience: idempotent). */
export const onboardingReminders = pgTable(
  'onboarding_reminders',
  {
    id: id(),
    orgId: orgRef(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => onboardingItems.id, { onDelete: 'cascade' }),
    leadDays: integer('lead_days').notNull(),
    /** `candidate` or `hr`. */
    audience: text('audience').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('onboarding_reminders_uq').on(t.itemId, t.leadDays, t.audience),
    orgIsolation(t.orgId),
  ],
);

/*
 * The company's joining kit (forms as data). The cover and each form are effective-dated JSON
 * definitions: a change is a new row, so what was in force on a day can still be read. A company
 * with no rows has no kit and sees no change. The joiner's answers to the company's own questions
 * are sealed, one envelope per case and filler. A render is one PDF being made: a print, or a
 * signature asked of one person on a frozen copy of the page; its HTML is sealed because it may
 * carry identity numbers in full.
 */

export const KIT_PARTIES = [
  'joiner',
  'hr',
  'manager',
  'finance',
  'safety',
  'it',
  'witness',
] as const;
export type KitParty = (typeof KIT_PARTIES)[number];

export const onboardingKits = pgTable(
  'onboarding_kits',
  {
    id: id(),
    orgId: orgRef(),
    /** Cover sheet, header and footer wording, the company's own questions. */
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    /** What the worker found when it counted the cover's pages; null until it has, or after a change. */
    fit: jsonb('fit').$type<{ stated: number; pages: number; fitsAt: unknown }>(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_kits_open_uq')
      .on(t.orgId)
      .where(sql`${t.effectiveTo} is null`),
    orgIsolation(t.orgId),
  ],
);

export const onboardingKitForms = pgTable(
  'onboarding_kit_forms',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    /** One form through its versions; a form made again under a retired code is another. */
    lineage: uuid('lineage').notNull().defaultRandom(),
    title: text('title').notNull(),
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    /** What the worker found when it counted the form's pages; null until it has, or after a change. */
    fit: jsonb('fit').$type<{ stated: number; pages: number; fitsAt: unknown }>(),
    sortOrder: integer('sort_order').notNull().default(0),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_kit_forms_open_uq')
      .on(t.orgId, t.code)
      .where(sql`${t.effectiveTo} is null`),
    index('onboarding_kit_forms_lookup_idx').on(t.orgId, t.code, t.effectiveFrom),
    orgIsolation(t.orgId),
  ],
);

export const onboardingKitAnswers = pgTable(
  'onboarding_kit_answers',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    party: text('party').notNull(),
    /** Sealed JSON `{ "own.key": value, "own.key#row": value }`. */
    valuesEnc: text('values_enc').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_kit_answers_case_party_uq').on(t.caseId, t.party),
    check('onboarding_kit_answers_party_ck', sql.raw(`"party" in (${list(KIT_PARTIES)})`)),
    orgIsolation(t.orgId),
  ],
);

/** What HR keeps about one form of one case: the verification tick, checklist remarks, witnesses. */
export const onboardingKitStates = pgTable(
  'onboarding_kit_states',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    formCode: text('form_code').notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verifiedBy: uuid('verified_by'),
    /** Fingerprint of the answers that were verified: a change makes the tick fall away. */
    verifiedHash: text('verified_hash'),
    /** Witness slot → the staff login asked to sign it. */
    witnesses: jsonb('witnesses').$type<Record<string, string>>().notNull().default({}),
    /** Checklist row → remarks, due date and ticks for a line with no uploaded document. */
    checklist: jsonb('checklist')
      .$type<
        Record<string, { remarks?: string; due?: string; submitted?: boolean; verified?: boolean }>
      >()
      .notNull()
      .default({}),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('onboarding_kit_states_case_form_uq').on(t.caseId, t.formCode),
    orgIsolation(t.orgId),
  ],
);

export const onboardingKitRenders = pgTable(
  'onboarding_kit_renders',
  {
    /** The pages each form of this print took, against what it states; set when the PDF is made. */
    pageCounts: jsonb('page_counts').$type<{ code: string; stated: number; pages: number }[]>(),
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => onboardingCases.id, { onDelete: 'cascade' }),
    /** Null for a print of the whole kit. */
    formCode: text('form_code'),
    /** `print`, `sign` (a signature asked online) or `paper` (a scan of the signed form). */
    purpose: text('purpose').notNull(),
    party: text('party'),
    /** The signature box of the form. */
    slot: text('slot'),
    signerUserId: uuid('signer_user_id').references(() => users.id),
    /** Fingerprint of the answers on the page, printed beside its code and revision. */
    dataHash: text('data_hash').notNull(),
    /** Each answer on the page → a keyed hash of its value then, so a later change can be named. */
    printed: jsonb('printed').$type<Record<string, string>>().notNull().default({}),
    /** The identity numbers the page carries in full: who may open the file depends on them. */
    inFull: jsonb('in_full').$type<string[]>().notNull().default([]),
    title: text('title').notNull(),
    footer: text('footer').notNull().default(''),
    /** The page to print, sealed. Null for a scan. */
    htmlEnc: text('html_enc'),
    renderState: text('render_state').notNull().default('queued'),
    renderAttempts: integer('render_attempts').notNull().default(0),
    documentId: uuid('document_id').references(() => documents.id),
    signingRequestId: uuid('signing_request_id').references(() => signingRequests.id),
    signState: text('sign_state').notNull().default('unsigned'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    signedName: text('signed_name'),
    /** Who recorded a scan. */
    recordedBy: uuid('recorded_by'),
    requestedBy: uuid('requested_by'),
    superseded: boolean('superseded').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index('onboarding_kit_renders_case_idx').on(t.caseId, t.formCode),
    index('onboarding_kit_renders_queue_idx').on(t.renderState, t.updatedAt),
    index('onboarding_kit_renders_signer_idx').on(t.orgId, t.signerUserId, t.signState),
    check('onboarding_kit_renders_purpose_ck', sql`${t.purpose} in ('print', 'sign', 'paper')`),
    check(
      'onboarding_kit_renders_render_ck',
      sql`${t.renderState} in ('queued', 'rendering', 'ready', 'failed')`,
    ),
    check('onboarding_kit_renders_sign_ck', sql`${t.signState} in ('unsigned', 'signed', 'paper')`),
    orgIsolation(t.orgId),
  ],
);

/**
 * Which identity numbers a joining form prints in full. One user proposes by saving the form, another
 * approves through the approval engine; until then the number prints masked. The latest approved row of
 * a form code is in force, and a form never prints more than it says here.
 */
export const onboardingKitReveals = pgTable(
  'onboarding_kit_reveals',
  {
    id: id(),
    orgId: orgRef(),
    formCode: text('form_code').notNull(),
    /** Which form of that code, and which revision of it, was asked about. */
    lineage: uuid('lineage').notNull(),
    revision: text('revision').notNull().default(''),
    identifiers: jsonb('identifiers').$type<string[]>().notNull(),
    status: text('status').notNull().default('pending'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('onboarding_kit_reveals_form_idx').on(t.orgId, t.formCode, t.status),
    uniqueIndex('onboarding_kit_reveals_pending_uq')
      .on(t.orgId, t.formCode, t.lineage, t.revision)
      .where(sql`${t.status} = 'pending'`),
    check(
      'onboarding_kit_reveals_status_ck',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`,
    ),
    orgIsolation(t.orgId),
  ],
);
