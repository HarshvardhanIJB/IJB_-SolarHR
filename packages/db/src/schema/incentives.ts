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
import { departments, orgs } from './org';
import { people } from './org-structure';

/*
 * Incentives (WP-44). What a scheme says (kind, who is eligible, rates, caps, the cycle length) lives
 * in its rule pack (`incentive_<code>`), never in columns: `incentive_schemes` only names a scheme and
 * points at its pack. Inputs are what happened. A cycle stores the inputs and the terms it used, so it
 * can be worked again to the paisa; its lines are what each person earns and the working behind it.
 * Money is integer paise. A paid cycle is never edited (migration guards), and a line reaches
 * payroll only through the run's input-source seam.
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
const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const INCENTIVE_KINDS = [
  'target',
  'slab',
  'deal',
  'milestone',
  'referral',
  'retention',
] as const;
export const INCENTIVE_CYCLE_STATUSES = [
  'draft',
  'computed',
  'verified',
  'approved',
  'paid',
  'cancelled',
  'closed',
] as const;
export const INCENTIVE_ROUTES = ['next_regular', 'off_cycle'] as const;
export const INCENTIVE_LINE_KINDS = ['earning', 'adjustment', 'clawback'] as const;
export const INCENTIVE_INPUT_SOURCES = ['entry', 'upload'] as const;
export const INCENTIVE_STATEMENT_STATUSES = [
  'queued',
  'waiting_for_template',
  'ready',
  'failed',
] as const;

export const incentiveSchemes = pgTable(
  'incentive_schemes',
  {
    id: id(),
    orgId: orgRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    /** The rule pack that holds the scheme's versions. */
    packKey: text('pack_key').notNull(),
    description: text('description'),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('incentive_schemes_code_uq').on(t.orgId, t.code),
    unique('incentive_schemes_pack_uq').on(t.orgId, t.packKey),
    check('incentive_schemes_kind_ck', sql`${t.kind} in (${list(INCENTIVE_KINDS)})`),
    orgIsolation(t.orgId),
  ],
);

/** One thing that happened: a number for a person or a team, a deal, a milestone, a referral. */
export const incentiveInputs = pgTable(
  'incentive_inputs',
  {
    id: id(),
    orgId: orgRef(),
    schemeId: uuid('scheme_id')
      .notNull()
      .references(() => incentiveSchemes.id),
    measureKey: text('measure_key').notNull(),
    personId: uuid('person_id').references(() => people.id),
    departmentId: uuid('department_id').references(() => departments.id),
    /** A deal, milestone or referral reference; empty for a plain measure. */
    ref: text('ref').notNull().default(''),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    occurredOn: date('occurred_on').notNull(),
    /** The measured value in thousandths (12.5 is 12500). */
    valueMilli: paise('value_milli').notNull(),
    /** Deal: `[{ personId, bps }]` totalling 10 000. Milestone: `[{ personId, role }]`. */
    shares: jsonb('shares')
      .$type<{ personId: string; bps?: number; role?: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    evidence: text('evidence').notNull(),
    source: text('source').notNull().default('entry'),
    /** The same fact entered twice has the same key and is refused. */
    dedupeKey: text('dedupe_key').notNull(),
    /** A deal, milestone or referral: paid once whatever its period (the key is the measure and reference alone). */
    isEvent: boolean('is_event').notNull().default(false),
    /** Who or which team the figure is about (person id, department id), for the overlap rule of plain measures. */
    subjectKey: text('subject_key').notNull().default(''),
    enteredBy: uuid('entered_by').notNull(),
    enteredOn: date('entered_on').notNull(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: uuid('voided_by'),
    voidReason: text('void_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('incentive_inputs_dedupe_uq')
      .on(t.orgId, t.schemeId, t.dedupeKey)
      .where(sql`${t.voidedAt} is null`),
    index('incentive_inputs_scheme_idx').on(t.orgId, t.schemeId, t.periodTo),
    index('incentive_inputs_person_idx').on(t.orgId, t.personId),
    check('incentive_inputs_source_ck', sql`${t.source} in (${list(INCENTIVE_INPUT_SOURCES)})`),
    check('incentive_inputs_period_ck', sql`${t.periodTo} >= ${t.periodFrom}`),
    check('incentive_inputs_value_ck', sql`${t.valueMilli} >= 0`),
    check('incentive_inputs_evidence_ck', sql`length(btrim(${t.evidence})) > 0`),
    check(
      'incentive_inputs_target_ck',
      sql`${t.personId} is not null or ${t.departmentId} is not null or jsonb_array_length(${t.shares}) > 0`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const incentiveCycles = pgTable(
  'incentive_cycles',
  {
    id: id(),
    orgId: orgRef(),
    schemeId: uuid('scheme_id')
      .notNull()
      .references(() => incentiveSchemes.id),
    /** Shown to people: INC-<scheme code>-<period start as YYMMDD>. */
    serial: text('serial').notNull(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    days: integer('days').notNull(),
    naturalDays: integer('natural_days').notNull(),
    status: text('status').notNull().default('draft'),
    route: text('route').notNull().default('next_regular'),
    /** The rule version the cycle was worked on, and what it said (so it can be worked again). */
    versionIds: text('version_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    terms: jsonb('terms').$type<unknown>(),
    /** A digest of the inputs when computed; the cycle is stale when the inputs no longer match. */
    inputsDigest: text('inputs_digest'),
    computeCount: integer('compute_count').notNull().default(0),
    preparedBy: uuid('prepared_by'),
    computedAt: timestamp('computed_at', { withTimezone: true }),
    verifiedBy: uuid('verified_by'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    paidOn: date('paid_on'),
    sentBackReason: text('sent_back_reason'),
    /** Why a cycle with nothing to pay was closed (a second person did it), or why it was cancelled. */
    closedReason: text('closed_reason'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    // A cancelled cycle gives its period back: the scheme's next cycle may open on it again.
    uniqueIndex('incentive_cycles_period_uq')
      .on(t.orgId, t.schemeId, t.periodFrom)
      .where(sql`${t.status} <> 'cancelled'`),
    uniqueIndex('incentive_cycles_serial_uq')
      .on(t.orgId, t.serial)
      .where(sql`${t.status} <> 'cancelled'`),
    index('incentive_cycles_status_idx').on(t.orgId, t.status, t.periodTo),
    check('incentive_cycles_status_ck', sql`${t.status} in (${list(INCENTIVE_CYCLE_STATUSES)})`),
    check('incentive_cycles_route_ck', sql`${t.route} in (${list(INCENTIVE_ROUTES)})`),
    check('incentive_cycles_period_ck', sql`${t.periodTo} >= ${t.periodFrom} and ${t.days} > 0`),
    orgIsolation(t.orgId),
  ],
);

/** The inputs a cycle was worked on, as they were (a snapshot: later changes do not reach it). */
export const incentiveCycleInputs = pgTable(
  'incentive_cycle_inputs',
  {
    id: id(),
    orgId: orgRef(),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => incentiveCycles.id),
    inputId: uuid('input_id')
      .notNull()
      .references(() => incentiveInputs.id),
    /** True when the input belongs to an earlier, paid cycle (it arrives as an adjustment). */
    late: boolean('late').notNull().default(false),
    snapshot: jsonb('snapshot').$type<unknown>().notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('incentive_cycle_inputs_uq').on(t.cycleId, t.inputId),
    index('incentive_cycle_inputs_input_idx').on(t.orgId, t.inputId),
    orgIsolation(t.orgId),
  ],
);

/** What one person earns in a cycle (or an adjustment or clawback from another), with its working. */
export const incentiveLines = pgTable(
  'incentive_lines',
  {
    id: id(),
    orgId: orgRef(),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => incentiveCycles.id),
    personId: personRef(),
    kind: text('kind').notNull().default('earning'),
    /** An adjustment line names the paid cycle it corrects. */
    adjustsCycleId: uuid('adjusts_cycle_id').references(() => incentiveCycles.id),
    legalEntityId: uuid('legal_entity_id'),
    amountPaise: paise('amount_paise').notNull(),
    rawPaise: paise('raw_paise')
      .notNull()
      .default(sql`0`),
    /** The working, as codes and parameters (`pure/compute.ts`). */
    steps: jsonb('steps').$type<unknown>().notNull(),
    /** What the person's seat, notice and earnings so far were (to work the cycle again). */
    facts: jsonb('facts').$type<unknown>(),
    /** The payroll run that paid it. */
    paidRunId: uuid('paid_run_id'),
    paidOn: date('paid_on'),
    /** A clawback: what payroll has taken so far (the engine carries the rest and takes it in later runs). */
    recoveredPaise: paise('recovered_paise')
      .notNull()
      .default(sql`0`),
    /** Taken by a run that held the person's pay: not yet released to them. */
    held: boolean('held').notNull().default(false),
    /** A line no payroll run can take: asked to leave payroll by one person, approved by another; still owed. */
    releaseRequestedBy: uuid('release_requested_by'),
    releaseReason: text('release_reason'),
    releaseApprovedBy: uuid('release_approved_by'),
    releasedOn: date('released_on'),
    /** Taken over by a final settlement (the reference it carries): payroll no longer offers it. */
    claimedRef: text('claimed_ref'),
    claimedOn: date('claimed_on'),
    ...timestamps(),
  },
  (t) => [
    index('incentive_lines_cycle_idx').on(t.orgId, t.cycleId),
    index('incentive_lines_person_idx').on(t.orgId, t.personId, t.paidOn),
    check('incentive_lines_kind_ck', sql`${t.kind} in (${list(INCENTIVE_LINE_KINDS)})`),
    check('incentive_lines_amount_ck', sql`${t.amountPaise} >= 0`),
    check(
      'incentive_lines_recovered_ck',
      sql`${t.recoveredPaise} >= 0 and ${t.recoveredPaise} <= ${t.amountPaise}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const incentiveCycleEvents = pgTable(
  'incentive_cycle_events',
  {
    id: id(),
    orgId: orgRef(),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => incentiveCycles.id),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    actorUserId: uuid('actor_user_id'),
    note: text('note'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('incentive_cycle_events_idx').on(t.orgId, t.cycleId, t.at), orgIsolation(t.orgId)],
);

/** The statement a person is given for a paid cycle: a document made from the template. */
export const incentiveStatements = pgTable(
  'incentive_statements',
  {
    id: id(),
    orgId: orgRef(),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => incentiveCycles.id),
    personId: personRef(),
    status: text('status').notNull().default('queued'),
    documentId: uuid('document_id'),
    madeAt: timestamp('made_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('incentive_statements_uq').on(t.cycleId, t.personId),
    index('incentive_statements_status_idx').on(t.orgId, t.status),
    check(
      'incentive_statements_status_ck',
      sql`${t.status} in (${list(INCENTIVE_STATEMENT_STATUSES)})`,
    ),
    orgIsolation(t.orgId),
  ],
);
