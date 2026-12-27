/*
 * What the screens may import: names only, no database or service code.
 */
export const OPENING_STATES = [
  'missing',
  'gap',
  'confirm',
  'waiting',
  'approved',
  'no_earlier_pay',
  'not_needed',
] as const;
export type OpeningState = (typeof OPENING_STATES)[number];
export const BATCH_STATUSES = [
  'dry_run_errors',
  'dry_run_clean',
  'awaiting_approval',
  'committed',
  'rejected',
] as const;
export type BatchStatus = (typeof BATCH_STATUSES)[number];
