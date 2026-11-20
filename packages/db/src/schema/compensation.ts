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
import { orgs } from './org';
import { employments, grades } from './org-structure';

/*
 * Compensation setup (WP-30). Salary components and structures, the grade-to-structure map, pay
 * assignments, per-employee contribution settings and allowance exceptions. Grade policy (bands,
 * allowances, notice, probation, limits) is NOT stored here: it lives in company-policy rule
 * packs (`salary_band`, `grade_allowances`, `grade_policy`) so it is edited and uploaded through
 * the rules studio.
 *
 * Everything that changes over time is an effective-dated row. A change is `pending` until a
 * second person approves it through the approval engine; only the approved row becomes `active`,
 * and the row it replaces becomes `superseded` with an end date. Salary amounts exist only as
 * encrypted envelopes (`*_enc`, kind `salary`). Migration 0015 holds the guards (no overlaps,
 * content frozen after submission, sealed values never overwritten, no deletes).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

const employmentRef = () =>
  uuid('employment_id')
    .notNull()
    .references(() => employments.id);

/**
 * draft: being written (structure versions only); pending: submitted, waiting for a second person;
 * active: approved (in force or dated in the future); superseded: replaced by a later approved row;
 * rejected / withdrawn: never became current.
 */
export const compStatus = pgEnum('comp_status', [
  'draft',
  'pending',
  'active',
  'superseded',
  'rejected',
  'withdrawn',
]);

/**
 * Library of salary components. Append-only: an edit is a new `revision` of the same `code`; the
 * highest revision is the current definition. Structures copy the definition they use, so a
 * later edit never changes an approved structure. Whether a component counts for PF, ESI or bonus
 * is derived from its `category` through the wage-definition rule pack; it is never stored here.
 */
export const salaryComponents = pgTable(
  'salary_components',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    revision: integer('revision').notNull().default(1),
    label: text('label').notNull(),
    /** A `wages_definition.bases` category variable (basic, hra, conveyance, ...). */
    category: text('category').notNull(),
    /** Formula in the rules formula language. */
    formula: text('formula').notNull(),
    eligibility: text('eligibility'),
    /** Whether this value is paid (an earning) or only a working value other formulas read. */
    paid: boolean('paid').notNull().default(true),
    taxable: boolean('taxable').notNull().default(true),
    prorate: boolean('prorate').notNull().default(true),
    description: text('description'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('salary_components_code_rev_uq').on(t.orgId, t.code, t.revision),
    index('salary_components_code_idx').on(t.orgId, t.code),
    orgIsolation(t.orgId),
  ],
);

export const salaryStructures = pgTable(
  'salary_structures',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('salary_structures_code_uq').on(t.orgId, t.code), orgIsolation(t.orgId)],
);

/** One component of a structure version, as copied from the library at design time. */
export interface StructureComponentSnapshot {
  code: string;
  revision: number;
  label: string;
  category: string;
  formula: string;
  eligibility?: string | null;
  paid: boolean;
  taxable: boolean;
  prorate: boolean;
}

/** Outcome of the last validation, kept with the version (no personal data: policy levels only). */
export interface StructureValidationSummary {
  ok: boolean;
  checkedAt: string;
  blocking: number;
  warnings: number;
  /** Grade codes the check ran across (the structure's served grades). */
  grades: string[];
  /** Extra sample annual pay levels in paise (text). */
  levels: string[];
}

export const salaryStructureVersions = pgTable(
  'salary_structure_versions',
  {
    id: id(),
    orgId: orgRef(),
    structureId: uuid('structure_id')
      .notNull()
      .references(() => salaryStructures.id),
    versionNo: integer('version_no').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    status: compStatus('status').notNull().default('draft'),
    components: jsonb('components').$type<StructureComponentSnapshot[]>().notNull().default([]),
    changeNote: text('change_note').notNull().default(''),
    validation: jsonb('validation').$type<StructureValidationSummary>(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('salary_structure_versions_no_uq').on(t.structureId, t.versionNo),
    index('salary_structure_versions_structure_idx').on(t.structureId, t.effectiveFrom),
    check(
      'salary_structure_versions_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A grade's default structure for a span of dates. */
export const gradeStructureMaps = pgTable(
  'grade_structure_maps',
  {
    id: id(),
    orgId: orgRef(),
    gradeId: uuid('grade_id')
      .notNull()
      .references(() => grades.id),
    structureId: uuid('structure_id')
      .notNull()
      .references(() => salaryStructures.id),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    status: compStatus('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('grade_structure_maps_grade_idx').on(t.gradeId, t.effectiveFrom),
    uniqueIndex('grade_structure_maps_pending_uq')
      .on(t.gradeId)
      .where(sql`${t.status} = 'pending'`),
    check(
      'grade_structure_maps_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * Annual pay of one employment from a date, on a structure version. The amount is an encrypted
 * envelope; the row never carries it in clear, as a hash or as a last-four value.
 */
export const payAssignments = pgTable(
  'pay_assignments',
  {
    id: id(),
    orgId: orgRef(),
    employmentId: employmentRef(),
    structureVersionId: uuid('structure_version_id')
      .notNull()
      .references(() => salaryStructureVersions.id),
    annualPayEnc: text('annual_pay_enc').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    /** joining | revision | promotion | correction | other */
    reason: text('reason').notNull(),
    note: text('note'),
    status: compStatus('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('pay_assignments_employment_idx').on(t.employmentId, t.effectiveFrom),
    uniqueIndex('pay_assignments_pending_uq')
      .on(t.employmentId)
      .where(sql`${t.status} = 'pending'`),
    check(
      'pay_assignments_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Per-employee statutory contribution settings (mirrors `EmployeeInput.statutory`). */
export const contributionSettings = pgTable(
  'contribution_settings',
  {
    id: id(),
    orgId: orgRef(),
    employmentId: employmentRef(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    pfMember: boolean('pf_member').notNull().default(true),
    pfRestrictToCeiling: boolean('pf_restrict_to_ceiling').notNull().default(true),
    pfEpsMember: boolean('pf_eps_member').notNull().default(true),
    /** none | amount | percent */
    pfVoluntaryKind: text('pf_voluntary_kind').notNull().default('none'),
    pfVoluntaryAmount: bigint('pf_voluntary_amount', { mode: 'bigint' }),
    pfVoluntaryPercent: text('pf_voluntary_percent'),
    esiIsDisabled: boolean('esi_is_disabled').notNull().default(false),
    esiWithinDisabilityWaiver: boolean('esi_within_disability_waiver').notNull().default(false),
    /** State whose professional tax, labour welfare fund and minimum wage apply. */
    stateCode: text('state_code').notNull(),
    ptIsWoman: boolean('pt_is_woman').notNull().default(false),
    ptExempt: boolean('pt_exempt').notNull().default(false),
    lwfApplicable: boolean('lwf_applicable').notNull().default(true),
    /** Null zone and skill: minimum-wage check marked not applicable by HR. */
    minWageZone: text('min_wage_zone'),
    minWageSkill: text('min_wage_skill'),
    status: compStatus('status').notNull().default('pending'),
    note: text('note'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('contribution_settings_employment_idx').on(t.employmentId, t.effectiveFrom),
    uniqueIndex('contribution_settings_pending_uq')
      .on(t.employmentId)
      .where(sql`${t.status} = 'pending'`),
    check(
      'contribution_settings_dates_ck',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check(
      'contribution_settings_vpf_ck',
      sql`(${t.pfVoluntaryKind} = 'none' and ${t.pfVoluntaryAmount} is null and ${t.pfVoluntaryPercent} is null)
        or (${t.pfVoluntaryKind} = 'amount' and ${t.pfVoluntaryAmount} is not null and ${t.pfVoluntaryAmount} >= 0)
        or (${t.pfVoluntaryKind} = 'percent' and ${t.pfVoluntaryPercent} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A request for an allowance beyond the grade's entitlement, for a period. */
export const allowanceExceptions = pgTable(
  'allowance_exceptions',
  {
    id: id(),
    orgId: orgRef(),
    employmentId: employmentRef(),
    /** Key of an allowance field of the `grade_allowances` pack. */
    allowanceKey: text('allowance_key').notNull(),
    /** Requested amount per month (or per day for the daily allowance): an encrypted envelope. */
    amountEnc: text('amount_enc').notNull(),
    reason: text('reason').notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    status: compStatus('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('allowance_exceptions_employment_idx').on(t.employmentId, t.fromDate),
    check('allowance_exceptions_dates_ck', sql`${t.toDate} >= ${t.fromDate}`),
    orgIsolation(t.orgId),
  ],
);
