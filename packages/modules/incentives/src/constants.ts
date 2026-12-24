/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const VERIFY_ENTITY = 'incentives.cycle_verification';
export const APPROVE_ENTITY = 'incentives.cycle_approval';

export const AUDIT = {
  scheme: 'incentives.scheme',
  input: 'incentives.input',
  cycle: 'incentives.cycle',
  line: 'incentives.line',
  statement: 'incentives.statement',
} as const;

/** The payroll input source this module registers, and the recovery type of a clawback. */
export const PAYROLL_SOURCE_KEY = 'incentives';
export const PAYROLL_SOURCE_LABEL = 'Incentives';
export const RECOVERY_TYPE = 'other';

export const STATEMENT_DOCUMENT_TYPE = 'incentive_statement';
export const STATEMENT_LAYOUT_VERSION = 1;

/** Rule packs of schemes are named `incentive_<code>`. */
export const PACK_PREFIX = 'incentive_';
export const packKeyOf = (code: string): string => `${PACK_PREFIX}${code}`;
export const COUNTRY = 'IN';

export const MEASURE_KEY = /^[a-z][a-z0-9_]{0,31}$/;
export const SCHEME_CODE = /^[a-z][a-z0-9]{0,23}$/;

/** The comment of a system withdrawal that only makes room for a fresh request (the cycle is not moved by it). */
export const RESUBMIT_COMMENT = 'Replaced by a new request.';
