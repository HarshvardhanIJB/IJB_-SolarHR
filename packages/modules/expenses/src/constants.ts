/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const POLICY_PACK = 'expense_policy';
export const COUNTRY = 'IN';
/** Lookup dimensions of the policy pack's per-category fields: grade code, then category code. */
export const GRADE_DIMENSION = 'grade';
export const CATEGORY_DIMENSION = 'category';

/** Approval entity types: the regular cycle and the emergency fast track. */
export const CLAIM_ENTITY = 'expenses.claim';
export const EMERGENCY_ENTITY = 'expenses.emergency_claim';

export const AUDIT = {
  claim: 'expenses.claim',
  bill: 'expenses.bill',
  dimension: 'expenses.dimension',
  mapping: 'expenses.ledger_mapping',
  payment: 'expenses.payment',
  voucher: 'expenses.voucher',
  export: 'expenses.export',
} as const;

export const BILL_OWNER_TYPE = 'expenses.bill';
export const BILL_DOCUMENT_TYPE = 'expense_bill';
export const VOUCHER_DOCUMENT_TYPE = 'expense_voucher';
export const SEQUENCE_KIND = 'expense_claim';

export const CLAIM_KINDS = ['regular', 'emergency'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export const CLAIM_STATUSES = [
  'draft',
  'submitted',
  'verified',
  'approved',
  'paid',
  'sent_back',
  'rejected',
  'withdrawn',
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const LINE_STATUSES = ['pending', 'accepted', 'reduced', 'rejected'] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

export const DIMENSION_KINDS = ['category', 'project', 'cost_centre'] as const;
export type DimensionKind = (typeof DIMENSION_KINDS)[number];

export const ROUTES = ['salary', 'separate'] as const;
export type Route = (typeof ROUTES)[number];
export const SEPARATE_MODES = ['bank_transfer', 'upi', 'cheque', 'cash'] as const;
export type SeparateMode = (typeof SEPARATE_MODES)[number];

/** The payroll input source's key (part of every line code in a run). */
export const PAYROLL_SOURCE_KEY = 'expenses';
export const PAYROLL_SOURCE_LABEL = 'Expense reimbursement';
/** The pay category reimbursements are counted in (outside every statutory wage). */
export const PAYROLL_CATEGORY = 'other_excluded';

export const MAX_BILLS_PER_CLAIM = 40;

export const FLAG_CODES = [
  'not_allowed',
  'over_bill_limit',
  'over_day_limit',
  'over_month_limit',
  'outside_window',
  'file_missing',
  'bills_later',
] as const;
export type FlagCode = (typeof FLAG_CODES)[number];

export const AGE_BUCKETS = ['0-2', '3-7', '8-14', '15-30', '31+'] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];
