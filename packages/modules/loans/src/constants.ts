/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const LOAN_ENTITY = 'loans.loan';
export const CHANGE_ENTITY = 'loans.change';

export const AUDIT = {
  loan: 'loans.loan',
  change: 'loans.change',
  recovery: 'loans.recovery',
} as const;

export const LOAN_KINDS = ['loan', 'advance'] as const;
export type LoanKind = (typeof LOAN_KINDS)[number];

export const LOAN_STATUSES = [
  'requested',
  'approved',
  'disbursed',
  'repaying',
  'closed',
  'rejected',
  'withdrawn',
] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];

export const CHANGE_KINDS = ['pause', 'early_closure', 'write_off'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export const CLOSE_REASONS = ['repaid', 'early', 'written_off'] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

export const INSTALMENT_STATUSES = ['scheduled', 'recovered', 'short', 'cancelled'] as const;
export type InstalmentStatus = (typeof INSTALMENT_STATUSES)[number];

/** The payroll input source the loans module registers, and the recovery type its lines carry. */
export const PAYROLL_SOURCE_KEY = 'loans';
export const PAYROLL_SOURCE_LABEL = 'Loans and advances';
export const RECOVERY_TYPE = 'loan';

export const MAX_INSTALMENTS = 120;
export const MAX_PAUSE_MONTHS = 12;
