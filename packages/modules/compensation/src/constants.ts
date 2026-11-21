/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const ALLOWANCE_KEYS = [
  'hra',
  'conveyance',
  'site',
  'mobile',
  'food',
  'vehicle',
  'daily',
] as const;
export type AllowanceKey = (typeof ALLOWANCE_KEYS)[number];
export const PER_DAY_ALLOWANCES: readonly AllowanceKey[] = ['daily'];

export const PAY_REASONS = ['joining', 'revision', 'promotion', 'correction', 'other'] as const;
export type PayReason = (typeof PAY_REASONS)[number];

export const COMPONENT_CODE = /^[a-z][a-z0-9_]{0,63}$/;
export const ANNUAL_PAY_VARIABLE = 'annual_pay';
export const GRADE_VARIABLE = 'grade';

export const SALARY_BAND_PACK = 'salary_band';
export const GRADE_ALLOWANCES_PACK = 'grade_allowances';
export const GRADE_POLICY_PACK = 'grade_policy';
export const POLICY_PACK_KEYS = [
  SALARY_BAND_PACK,
  GRADE_ALLOWANCES_PACK,
  GRADE_POLICY_PACK,
] as const;

/** Statutory packs that depend on the state of work: without a state their rules are not looked up. */
export const STATE_SCOPED_PACKS = ['professional_tax', 'lwf'] as const;
