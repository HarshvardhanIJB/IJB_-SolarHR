/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const POLICY_PACK = 'settlement_policy';
export const COUNTRY = 'IN';

/** Approval entity types: each stage is a one-step approval held as data. */
export const VERIFY_ENTITY = 'settlements.settlement_verification';
export const APPROVE_ENTITY = 'settlements.settlement_approval';
export const BONUS_ENTITY = 'settlements.bonus_run_approval';

export const AUDIT = {
  settlement: 'settlements.settlement',
  recovery: 'settlements.recovery',
  statement: 'settlements.statement',
  bonusRun: 'settlements.bonus_run',
  /** One person's row of a bonus run: claims taken, released and paid. */
  bonusRow: 'settlements.bonus_run_person',
  gratuity: 'settlements.gratuity_accrual',
} as const;

/** Purposes of the sealed columns. */
export const SEAL = {
  input: 'settlements.input',
  result: 'settlements.result',
  bonusTotals: 'bonus_runs.totals',
  bonusPerson: 'bonus_run_people.result',
  accrual: 'gratuity_accruals.figures',
  recovery: 'settlement_recoveries.amount',
  overtimeWages: 'settlement_overtime_owed.wages',
  overtimeSettled: 'settlement_events.overtime_settled',
} as const;

/** The payroll input sources this module registers (part of every line code in a run). */
export const SETTLEMENT_SOURCE = 'settlement';
export const SETTLEMENT_SOURCE_LABEL = 'Final settlement';
export const OVERTIME_OWED_SOURCE = 'overtime_owed';
export const OVERTIME_OWED_SOURCE_LABEL = 'Overtime owed on leaving';
export const BONUS_SOURCE = 'bonus';
export const BONUS_SOURCE_LABEL = 'Statutory bonus';

export const STATEMENT_DOC_TYPE = 'settlement_statement';
export const BONUS_REGISTER_DOC_TYPE = 'bonus_register';
/** A permission no role holds: the statement opens only through this module's procedures. */
export const STATEMENT_FILE_ACCESS = 'settlements.statement.file_access';
/** A permission no role holds: the bonus register opens only through this module. */
export const REGISTER_FILE_ACCESS = 'settlements.register.file_access';
export const STATEMENT_QUEUE = 'settlements.statement-render';

export const SETTLEMENT_STATUSES = [
  'draft',
  'verifying',
  'verified',
  'approved',
  'paid',
  'cancelled',
] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];

export const BONUS_RUN_STATUSES = ['draft', 'approving', 'approved', 'paid', 'cancelled'] as const;
export type BonusRunStatus = (typeof BONUS_RUN_STATUSES)[number];

export const RECOVERY_TYPES = ['asset', 'advance', 'loan', 'other'] as const;
export type RecoveryType = (typeof RECOVERY_TYPES)[number];

/** Notification event keys. */
export const EVENTS = { statementReady: 'settlements.statement.ready' } as const;

/** A recovery amount is sealed for its own row: an envelope copied to another row does not open. */
export const recoverySeal = (recoveryId: string) => `${SEAL.recovery}:${recoveryId}`;
