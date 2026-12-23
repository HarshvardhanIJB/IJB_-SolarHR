/** The approval entity of an uploaded migration file. */
export const BATCH_ENTITY = 'migration.batch';
export const BATCH_AUDIT = 'migration.batch';
/** Seals the parsed rows of a batch while it waits for approval. */
export const PAYLOAD_PURPOSE = 'migration_batches.payload';
/** Seals the monthly gross read from a pay file. */
export const PAY_TOTAL_PURPOSE = 'migration_batches.pay_total';

export type StepKey = 'organisation' | 'people' | 'identifiers' | 'leave' | 'pay';

/** The imports in the order a company goes live. `organisation` is the hierarchy import of the org module. */
export const STEPS: readonly { key: StepKey; specKey: string; staged: boolean }[] = [
  { key: 'organisation', specKey: 'org.hierarchy', staged: false },
  { key: 'people', specKey: 'people.employees', staged: true },
  { key: 'identifiers', specKey: 'people.statutory', staged: true },
  { key: 'leave', specKey: 'leave.opening', staged: true },
  { key: 'pay', specKey: 'compensation.pay_history', staged: true },
] as const;

export const STAGED_SPECS: readonly string[] = STEPS.filter((s) => s.staged).map((s) => s.specKey);

/**
 * Specs the plain Excel kit must not commit on one person's say: pay and balances go through a
 * migration batch and a second person's approval. (`people.statutory` is not listed: its values
 * already land as pending requests that a second person approves one by one, so the kit page stays;
 * the checklist adds a batch approval on top of that.)
 */
export const APPROVAL_ONLY_SPECS: readonly string[] = ['leave.opening', 'compensation.pay_history'];

export type StepState =
  | 'not_started'
  | 'in_progress'
  | 'dry_run_errors'
  | 'dry_run_clean'
  | 'awaiting_approval'
  | 'committed';
