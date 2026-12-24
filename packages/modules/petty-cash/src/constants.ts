/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const PETTY_PACK = 'cash_payment_limit';
export const PETTY_PACK_FIELD = 'cash_payment_limit_per_payee_day';

/** Approval entity types. Each is one workflow (data). */
export const FLOAT_CHANGE_ENTITY = 'pettycash.float_change';
export const CANCEL_ENTITY = 'pettycash.cancellation';
export const SETTINGS_ENTITY = 'pettycash.settings';
export const VOUCHER_ENTITY = 'pettycash.voucher';
export const VARIANCE_ENTITY = 'pettycash.variance';
export const REPLENISHMENT_ENTITY = 'pettycash.replenishment';

export const AUDIT = {
  float: 'pettycash.float',
  change: 'pettycash.change',
  draft: 'pettycash.draft',
  voucher: 'pettycash.voucher',
  day: 'pettycash.day_close',
  replenishment: 'pettycash.replenishment',
  export: 'pettycash.export',
} as const;

/**
 * The number format whose `year_start_month` says when petty cash's financial year starts (the same
 * place claim serials and offer letters take it from). Numbers run per float within that year.
 */
export const VOUCHER_SEQUENCE_KIND = 'petty_cash_voucher';

export const BILL_OWNER_TYPE = 'pettycash.draft';
export const BILL_DOCUMENT_TYPE = 'petty_cash_bill';

export const VOUCHER_TYPES = ['payment', 'receipt'] as const;
export type VoucherType = (typeof VOUCHER_TYPES)[number];
export type VoucherSource = 'manual' | 'opening' | 'topup' | 'replenishment' | 'reversal';
export type DraftStatus =
  'draft' | 'awaiting_approval' | 'approved' | 'rejected' | 'posted' | 'discarded';
export type ChangeKind =
  'open' | 'limit' | 'topup' | 'handover' | 'cancel' | 'settings' | 'call_off';

/** Notes and coins counted, as face values in paise; "1" counts loose paise. */
export const DENOMINATIONS = [
  50_000, 20_000, 10_000, 5_000, 2_000, 1_000, 500, 200, 100, 1,
] as const;
