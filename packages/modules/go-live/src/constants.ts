/** The approval entity of an uploaded go-live file. */
export const BATCH_ENTITY = 'go_live.batch';
/** Pay goes to its own route: a second person who may see pay (`sensitive.salary.reveal`), not the administrator. */
export const PAY_ENTITY = 'go_live.pay_batch';
export const BATCH_AUDIT = 'go_live.batch';
/** Seals the parsed rows of a batch while it waits for approval. */
export const PAYLOAD_PURPOSE = 'go_live_batches.payload';
/** Seals the monthly gross read from a pay file. */
export const PAY_TOTAL_PURPOSE = 'go_live_batches.pay_total';
/** A batch that was uploaded and never sent, and is older than this, has its sealed rows blanked by a sweep. */
export const ABANDONED_AFTER_DAYS = 14;

export type StepKey = 'organisation' | 'people' | 'identifiers' | 'leave' | 'pay' | 'logins';

/**
 * How a step is done: `org` is the hierarchy import of the org module (its own review and approval);
 * `kit` is an existing Excel import page, listed here as it is (its state is read from the runs it
 * recorded, and no approval is added to it); `staged` is held here and committed on a second person's
 * approval; `access` is done on the access administration screen (sign-ins for the imported people),
 * its state read from `loginState`.
 */
export type StepMode = 'org' | 'kit' | 'staged' | 'access';

/** The imports in the order a company goes live. */
export const STEPS: readonly {
  key: StepKey;
  specKey: string | null;
  mode: StepMode;
  href: string | null;
}[] = [
  {
    key: 'organisation',
    specKey: 'org.hierarchy',
    mode: 'org',
    href: '/staff/organisation/import',
  },
  {
    key: 'people',
    specKey: 'people.employees',
    mode: 'kit',
    href: '/staff/people/import/employees',
  },
  {
    key: 'identifiers',
    specKey: 'people.statutory',
    mode: 'kit',
    href: '/staff/people/import/statutory',
  },
  { key: 'leave', specKey: 'leave.opening', mode: 'staged', href: null },
  { key: 'pay', specKey: 'compensation.pay_history', mode: 'staged', href: null },
  { key: 'logins', specKey: null, mode: 'access', href: '/staff/settings/access' },
] as const;

export const STAGED_SPECS: readonly string[] = STEPS.filter((s) => s.mode === 'staged').map(
  (s) => s.specKey!,
);

/**
 * Specs the plain Excel kit must not commit on one person's say: pay and balances go through a
 * batch and a second person's approval. The people and statutory imports stay as they are (their
 * values already land as pending requests a second person approves one by one); the checklist lists
 * them and does not add an approval to them.
 */
export const APPROVAL_ONLY_SPECS: readonly string[] = ['leave.opening', 'compensation.pay_history'];

export type StepState =
  | 'not_started'
  | 'in_progress'
  | 'dry_run_errors'
  | 'dry_run_clean'
  | 'awaiting_approval'
  | 'committed'
  | 'not_available';
