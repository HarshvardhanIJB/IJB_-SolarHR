/*
 * Plain constants safe to import from browser code.
 */
export const POLICY_PACK = 'payroll_policy';
export const COUNTRY = 'IN';

/** Approval entity types. Each is one step held as data in a workflow. */
export const VERIFY_ENTITY = 'payroll.run_verification';
export const APPROVE_ENTITY = 'payroll.run_approval';
export const ADJUSTMENT_ENTITY = 'payroll.adjustment';
export const HOLD_ENTITY = 'payroll.hold';

/** Audit entity types. */
export const AUDIT = {
  group: 'payroll.pay_group',
  groupVersion: 'payroll.pay_group_version',
  run: 'payroll.run',
  person: 'payroll.run_person',
  adjustmentType: 'payroll.adjustment_type',
  adjustment: 'payroll.adjustment',
  hold: 'payroll.hold',
  review: 'payroll.variance_review',
  result: 'payroll.result',
} as const;

/** Notification event keys. */
export const EVENTS = {
  sentBack: 'payroll.run_sent_back',
  waiting: 'payroll.run_waiting',
} as const;

/** The queue the worker reads compute jobs from. The payload carries ids only, never an amount. */
export const COMPUTE_QUEUE = 'payroll-run.compute';

/** Purposes of the sealed columns (`<table>.<column>`). */
export const SEAL = {
  input: 'payroll_run_people.input',
  result: 'payroll_run_people.result',
  extras: 'payroll_run_people.extras',
  totals: 'payroll_runs.totals',
  adjustment: 'payroll_adjustments.amount',
} as const;

/** Longest list of people in one run. */
export const MAX_RUN_PEOPLE = 2000;

/** WP-39: the statutory pack that says which levies apply to a payment after exit. */
export const AFTER_EXIT_PACK = 'after_exit_payments';

/**
 * Salary for days worked that a locked month did not pay, paid by a supplementary run of it. It is
 * salary, so it counts in the wages basic pay counts in and is taxed: the law's treatment, not a
 * choice, which is why every site has it beside the one-offs it enters itself.
 */
export const SALARY_DAYS_WORKED = {
  key: 'salary_days_worked',
  label: 'Salary for days worked',
  kind: 'earning',
  category: 'basic',
  taxable: true,
} as const;
