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
import { people } from './org-structure';

/*
 * Petty cash (WP-43). Money is integer paise (bigint).
 *
 * The ledger is `petty_cash_vouchers`: insert-only. A trigger (in the migration, hand-written)
 * takes the float's row lock, gives the voucher its number and running balance, and refuses a
 * posting into a closed day, below zero, or without the record that allows it. So a number cannot
 * be skipped or reused and a balance cannot drift, whatever code inserts the row. A voucher being
 * written is a `petty_cash_drafts` row and has no number.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = (name: string) => uuid(name).references(() => people.id);
const paise = (name: string) => bigint(name, { mode: 'bigint' });
const zero = sql`0`;
const at = (name: string) => timestamp(name, { withTimezone: true });
const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const PETTY_FLOAT_STATUSES = ['proposed', 'active', 'rejected'] as const;
export const PETTY_CHANGE_KINDS = [
  'open',
  'limit',
  'topup',
  'handover',
  'cancel',
  'settings',
  'call_off',
] as const;
export const PETTY_CHANGE_STATUSES = [
  'signing',
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'called_off',
] as const;
export const PETTY_VOUCHER_TYPES = ['payment', 'receipt'] as const;
export const PETTY_VOUCHER_SOURCES = [
  'manual',
  'opening',
  'topup',
  'replenishment',
  'reversal',
] as const;
export const PETTY_DRAFT_STATUSES = [
  'draft',
  'awaiting_approval',
  'approved',
  'rejected',
  'posted',
  'discarded',
] as const;
export const PETTY_REVIEW_STATUSES = ['none', 'pending', 'accepted', 'not_accepted'] as const;
export const PETTY_REPLENISHMENT_STATUSES = [
  'requested',
  'approved',
  'rejected',
  'withdrawn',
  'received',
  'called_off',
] as const;

/** A flag on a voucher or draft (today: the bill looks already paid). */
export interface PettyFlag {
  code: 'duplicate_bill';
  source: 'expense' | 'voucher';
  /** The claim serial or voucher number it matches. */
  ref: string;
  match: 'file' | 'number';
}

/** Notes and coins counted: the face value in paise (as a string) → how many. */
export type PettyDenominations = Record<string, number>;

export const pettyCashFloats = pgTable(
  'petty_cash_floats',
  {
    id: id(),
    orgId: orgRef(),
    /** Short code used in voucher numbers, e.g. PUN1. */
    code: text('code').notNull(),
    name: text('name').notNull(),
    legalEntityId: uuid('legal_entity_id').notNull(),
    locationId: uuid('location_id').notNull(),
    /** One custodian at a time; changes only by an approved handover. */
    custodianPersonId: personRef('custodian_person_id').notNull(),
    limitPaise: paise('limit_paise').notNull(),
    /** Always the running balance of the last voucher (guarded by trigger). */
    balancePaise: paise('balance_paise').notNull().default(zero),
    status: text('status').notNull().default('proposed'),
    /**
     * The month its financial year starts, copied by the trigger from the petty cash number format
     * when the float is opened and kept: changing the format affects floats opened later.
     */
    yearStartMonth: integer('year_start_month').notNull().default(0),
    /** The approved change that last set the custodian, limit or status. */
    appliedChangeId: uuid('applied_change_id'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('petty_cash_floats_code_uq').on(t.orgId, t.code),
    index('petty_cash_floats_custodian_idx').on(t.orgId, t.custodianPersonId),
    check('petty_cash_floats_status_ck', sql`${t.status} in (${list(PETTY_FLOAT_STATUSES)})`),
    check('petty_cash_floats_amounts_ck', sql`${t.limitPaise} > 0 and ${t.balancePaise} >= 0`),
    check('petty_cash_floats_month_ck', sql`${t.yearStartMonth} between 1 and 12`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A money or control change asked by one user and decided by another through the approval engine:
 * opening a float, its limit, a top-up, a handover, cancelling a posted voucher, the settings.
 */
export const pettyCashChanges = pgTable(
  'petty_cash_changes',
  {
    id: id(),
    orgId: orgRef(),
    /** Null for a settings change. */
    floatId: uuid('float_id').references(() => pettyCashFloats.id),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('pending'),
    legalEntityId: uuid('legal_entity_id'),
    /** The float's custodian when the change was asked (the new one for an opening). */
    custodianPersonId: personRef('custodian_person_id'),
    proposedCustodianPersonId: personRef('proposed_custodian_person_id'),
    proposedLimitPaise: paise('proposed_limit_paise'),
    /** Opening cash or top-up amount. */
    amountPaise: paise('amount_paise'),
    voucherLimitPaise: paise('voucher_limit_paise'),
    varianceReviewPaise: paise('variance_review_paise'),
    duplicateNeedsApproval: boolean('duplicate_needs_approval'),
    backdateLimitDays: integer('backdate_limit_days'),
    /** Calling off approved cash that never arrived: the opening or top-up, or the replenishment. */
    targetChangeId: uuid('target_change_id'),
    targetReplenishmentId: uuid('target_replenishment_id'),
    /** The posted voucher a cancellation reverses. */
    voucherId: uuid('voucher_id'),
    reason: text('reason'),
    /** Handover: the count both custodians sign. */
    denominations: jsonb('denominations').$type<PettyDenominations>(),
    bookPaise: paise('book_paise'),
    countedPaise: paise('counted_paise'),
    variancePaise: paise('variance_paise'),
    /** Handover: the outgoing custodian has left or lost their login, so only the incoming signs. */
    outgoingAbsent: boolean('outgoing_absent').notNull().default(false),
    outgoingSignedBy: uuid('outgoing_signed_by'),
    outgoingSignedAt: at('outgoing_signed_at'),
    incomingSignedBy: uuid('incoming_signed_by'),
    incomingSignedAt: at('incoming_signed_at'),
    requestedBy: uuid('requested_by').notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: at('decided_at'),
    /** Opening cash and top-ups: when the custodian confirmed the cash and its receipt was posted. */
    receivedBy: uuid('received_by'),
    receivedAt: at('received_at'),
    approvalRequestId: uuid('approval_request_id'),
    /** Set by the guard when the float or settings take this change: it is applied once. */
    applied: boolean('applied').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index('petty_cash_changes_float_idx').on(t.orgId, t.floatId, t.status),
    uniqueIndex('petty_cash_changes_open_uq')
      .on(t.orgId, t.floatId, t.kind)
      .where(sql`${t.status} in ('signing', 'pending') and ${t.kind} <> 'cancel'`),
    uniqueIndex('petty_cash_changes_open_settings_uq')
      .on(t.orgId, t.kind)
      .where(sql`${t.status} = 'pending' and ${t.kind} = 'settings'`),
    uniqueIndex('petty_cash_changes_open_cancel_uq')
      .on(t.orgId, t.voucherId)
      .where(sql`${t.status} in ('pending', 'approved') and ${t.kind} = 'cancel'`),
    uniqueIndex('petty_cash_changes_call_off_change_uq')
      .on(t.orgId, t.targetChangeId)
      .where(sql`${t.status} in ('pending', 'approved') and ${t.targetChangeId} is not null`),
    uniqueIndex('petty_cash_changes_call_off_replenishment_uq')
      .on(t.orgId, t.targetReplenishmentId)
      .where(
        sql`${t.status} in ('pending', 'approved') and ${t.targetReplenishmentId} is not null`,
      ),
    check(
      'petty_cash_changes_target_ck',
      sql`num_nonnulls(${t.targetChangeId}, ${t.targetReplenishmentId})
        = case when ${t.kind} = 'call_off' then 1 else 0 end`,
    ),
    check('petty_cash_changes_kind_ck', sql`${t.kind} in (${list(PETTY_CHANGE_KINDS)})`),
    check('petty_cash_changes_status_ck', sql`${t.status} in (${list(PETTY_CHANGE_STATUSES)})`),
    check(
      'petty_cash_changes_variance_ck',
      sql`${t.variancePaise} is null or (${t.variancePaise} = ${t.countedPaise} - ${t.bookPaise}
        and (${t.variancePaise} = 0 or length(btrim(coalesce(${t.reason}, ''))) > 0))`,
    ),
    check('petty_cash_changes_float_ck', sql`(${t.kind} = 'settings') = (${t.floatId} is null)`),
    orgIsolation(t.orgId),
  ],
);

/** The settings in force (one row); changed only by an approved `settings` change. */
export const pettyCashSettings = pgTable(
  'petty_cash_settings',
  {
    id: id(),
    orgId: orgRef(),
    /** A payment above this needs approval before it is posted. */
    voucherLimitPaise: paise('voucher_limit_paise').notNull(),
    /** A day-close difference above this (either way) needs a second person. */
    varianceReviewPaise: paise('variance_review_paise').notNull(),
    duplicateNeedsApproval: boolean('duplicate_needs_approval').notNull().default(true),
    /** How many days back a voucher may be dated. */
    backdateLimitDays: integer('backdate_limit_days').notNull().default(30),
    appliedChangeId: uuid('applied_change_id'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('petty_cash_settings_org_uq').on(t.orgId),
    check(
      'petty_cash_settings_amounts_ck',
      sql`${t.voucherLimitPaise} >= 0 and ${t.varianceReviewPaise} >= 0
        and ${t.backdateLimitDays} between 0 and 365`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A voucher being written: editable, unnumbered, and no money has moved in the book. */
export const pettyCashDrafts = pgTable(
  'petty_cash_drafts',
  {
    id: id(),
    orgId: orgRef(),
    floatId: uuid('float_id')
      .notNull()
      .references(() => pettyCashFloats.id),
    legalEntityId: uuid('legal_entity_id').notNull(),
    custodianPersonId: personRef('custodian_person_id').notNull(),
    type: text('type').notNull(),
    status: text('status').notNull().default('draft'),
    /** The date of the transaction; earlier than the posting date for a missed entry. */
    txnDate: date('txn_date').notNull(),
    party: text('party').notNull(),
    purpose: text('purpose').notNull(),
    categoryCode: text('category_code').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    billNumber: text('bill_number'),
    /** The bill (a core document owned by this draft). */
    documentId: uuid('document_id'),
    /** Why this goes on although the bill looks already paid. */
    duplicateReason: text('duplicate_reason'),
    projectCode: text('project_code'),
    costCentreCode: text('cost_centre_code'),
    /** The flags the approver was shown: a new one sends the draft back for approval. */
    approvalFlags: jsonb('approval_flags')
      .$type<PettyFlag[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    voucherId: uuid('voucher_id'),
    approvalRequestId: uuid('approval_request_id'),
    decidedBy: uuid('decided_by'),
    decidedAt: at('decided_at'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('petty_cash_drafts_float_idx').on(t.orgId, t.floatId, t.status),
    check('petty_cash_drafts_type_ck', sql`${t.type} in (${list(PETTY_VOUCHER_TYPES)})`),
    check('petty_cash_drafts_status_ck', sql`${t.status} in (${list(PETTY_DRAFT_STATUSES)})`),
    check('petty_cash_drafts_amount_ck', sql`${t.amountPaise} > 0`),
    orgIsolation(t.orgId),
  ],
);

/** The ledger. Insert-only: a posted voucher is never edited or deleted. */
export const pettyCashVouchers = pgTable(
  'petty_cash_vouchers',
  {
    id: id(),
    orgId: orgRef(),
    floatId: uuid('float_id')
      .notNull()
      .references(() => pettyCashFloats.id),
    /** Copied from the float by the trigger. */
    legalEntityId: uuid('legal_entity_id').notNull(),
    custodianPersonId: personRef('custodian_person_id').notNull(),
    /**
     * The financial year of the posting date and its label ("26-27"), set by the trigger from the
     * product's year start (`sequence_formats`, kind `petty_cash_voucher`).
     */
    fyStart: integer('fy_start').notNull().default(0),
    fyLabel: text('fy_label').notNull().default(''),
    /** The order of posting on the float, only ever growing: balances are read by it. */
    seq: integer('seq').notNull().default(0),
    /** Gap-free per float and financial year; set by the trigger. */
    number: integer('number').notNull().default(0),
    type: text('type').notNull(),
    source: text('source').notNull(),
    /** The cash book day. */
    postingDate: date('posting_date').notNull(),
    txnDate: date('txn_date').notNull(),
    party: text('party').notNull(),
    purpose: text('purpose').notNull(),
    categoryCode: text('category_code'),
    amountPaise: paise('amount_paise').notNull(),
    /** Set by the trigger; never below zero. */
    balanceAfterPaise: paise('balance_after_paise').notNull().default(zero),
    billNumber: text('bill_number'),
    billSha256: text('bill_sha256'),
    documentId: uuid('document_id'),
    projectCode: text('project_code'),
    costCentreCode: text('cost_centre_code'),
    draftId: uuid('draft_id').references(() => pettyCashDrafts.id),
    changeId: uuid('change_id').references(() => pettyCashChanges.id),
    replenishmentId: uuid('replenishment_id'),
    reversesVoucherId: uuid('reverses_voucher_id'),
    reason: text('reason'),
    flags: jsonb('flags')
      .$type<PettyFlag[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    postedBy: uuid('posted_by').notNull(),
    approvedBy: uuid('approved_by'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('petty_cash_vouchers_number_uq').on(t.floatId, t.fyStart, t.number),
    unique('petty_cash_vouchers_seq_uq').on(t.floatId, t.seq),
    unique('petty_cash_vouchers_draft_uq').on(t.draftId),
    unique('petty_cash_vouchers_change_uq').on(t.changeId),
    unique('petty_cash_vouchers_replenishment_uq').on(t.replenishmentId),
    unique('petty_cash_vouchers_reverses_uq').on(t.reversesVoucherId),
    index('petty_cash_vouchers_day_idx').on(t.orgId, t.floatId, t.postingDate),
    index('petty_cash_vouchers_bill_idx').on(t.orgId, t.billSha256),
    check('petty_cash_vouchers_type_ck', sql`${t.type} in (${list(PETTY_VOUCHER_TYPES)})`),
    check('petty_cash_vouchers_source_ck', sql`${t.source} in (${list(PETTY_VOUCHER_SOURCES)})`),
    check(
      'petty_cash_vouchers_amounts_ck',
      sql`${t.amountPaise} > 0 and ${t.balanceAfterPaise} >= 0`,
    ),
    check('petty_cash_vouchers_dates_ck', sql`${t.txnDate} <= ${t.postingDate}`),
    orgIsolation(t.orgId),
  ],
);

/**
 * One day closed against a physical count. The figures and the difference are computed by the
 * trigger from the ledger and the notes counted; the difference is kept, never adjusted away.
 */
export const pettyCashDayCloses = pgTable(
  'petty_cash_day_closes',
  {
    id: id(),
    orgId: orgRef(),
    floatId: uuid('float_id')
      .notNull()
      .references(() => pettyCashFloats.id),
    legalEntityId: uuid('legal_entity_id').notNull(),
    custodianPersonId: personRef('custodian_person_id').notNull(),
    day: date('day').notNull(),
    openingPaise: paise('opening_paise').notNull().default(zero),
    receiptsPaise: paise('receipts_paise').notNull().default(zero),
    paymentsPaise: paise('payments_paise').notNull().default(zero),
    closingPaise: paise('closing_paise').notNull().default(zero),
    denominations: jsonb('denominations').$type<PettyDenominations>().notNull(),
    countedPaise: paise('counted_paise').notNull().default(zero),
    /** Counted minus book. */
    variancePaise: paise('variance_paise').notNull().default(zero),
    reason: text('reason'),
    reviewStatus: text('review_status').notNull().default('none'),
    reviewedBy: uuid('reviewed_by'),
    reviewedAt: at('reviewed_at'),
    closedBy: uuid('closed_by').notNull(),
    approvalRequestId: uuid('approval_request_id'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('petty_cash_day_closes_day_uq').on(t.floatId, t.day),
    check(
      'petty_cash_day_closes_review_ck',
      sql`${t.reviewStatus} in (${list(PETTY_REVIEW_STATUSES)})`,
    ),
    check(
      'petty_cash_day_closes_variance_ck',
      sql`${t.variancePaise} = ${t.countedPaise} - ${t.closingPaise}
        and ${t.closingPaise} = ${t.openingPaise} + ${t.receiptsPaise} - ${t.paymentsPaise}`,
    ),
    check(
      'petty_cash_day_closes_reason_ck',
      sql`${t.variancePaise} = 0 or length(btrim(coalesce(${t.reason}, ''))) > 0`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** A request to put back what was spent since the last one. */
export const pettyCashReplenishments = pgTable(
  'petty_cash_replenishments',
  {
    id: id(),
    orgId: orgRef(),
    floatId: uuid('float_id')
      .notNull()
      .references(() => pettyCashFloats.id),
    legalEntityId: uuid('legal_entity_id').notNull(),
    custodianPersonId: personRef('custodian_person_id').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    status: text('status').notNull().default('requested'),
    requestedBy: uuid('requested_by').notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: at('decided_at'),
    receivedBy: uuid('received_by'),
    receivedAt: at('received_at'),
    receiptVoucherId: uuid('receipt_voucher_id'),
    approvalRequestId: uuid('approval_request_id'),
    ...timestamps(),
  },
  (t) => [
    index('petty_cash_replenishments_float_idx').on(t.orgId, t.floatId, t.status),
    uniqueIndex('petty_cash_replenishments_open_uq')
      .on(t.orgId, t.floatId)
      .where(sql`${t.status} in ('requested', 'approved')`),
    check(
      'petty_cash_replenishments_status_ck',
      sql`${t.status} in (${list(PETTY_REPLENISHMENT_STATUSES)})`,
    ),
    check('petty_cash_replenishments_amount_ck', sql`${t.amountPaise} > 0`),
    orgIsolation(t.orgId),
  ],
);

/** The vouchers a replenishment pays back: a payment counts, its later reversal counts against. */
export const pettyCashReplenishmentLines = pgTable(
  'petty_cash_replenishment_lines',
  {
    id: id(),
    orgId: orgRef(),
    replenishmentId: uuid('replenishment_id')
      .notNull()
      .references(() => pettyCashReplenishments.id),
    voucherId: uuid('voucher_id')
      .notNull()
      .references(() => pettyCashVouchers.id),
    /** Signed. */
    amountPaise: paise('amount_paise').notNull(),
    /** False once the replenishment is rejected or withdrawn, so the voucher can be asked again. */
    live: boolean('live').notNull().default(true),
  },
  (t) => [
    uniqueIndex('petty_cash_replenishment_lines_voucher_uq')
      .on(t.orgId, t.voucherId)
      .where(sql`${t.live}`),
    index('petty_cash_replenishment_lines_request_idx').on(t.orgId, t.replenishmentId),
    orgIsolation(t.orgId),
  ],
);
