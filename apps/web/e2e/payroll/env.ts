import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
export const PREPARER_STATE = join(import.meta.dirname, '.auth', 'preparer.json');
export const VERIFIER_STATE = join(import.meta.dirname, '.auth', 'verifier.json');
export const APPROVER_STATE = join(import.meta.dirname, '.auth', 'approver.json');
export const PAYER_STATE = join(import.meta.dirname, '.auth', 'payer.json');
export const READER_STATE = join(import.meta.dirname, '.auth', 'reader.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');

/**
 * File holding the instant the web server treats as "now" for the payroll run (the server reads it
 * when PAYROLL_TEST_CLOCK_FILE names it, outside production only). This package's own: moving it never
 * moves another package's clock.
 */
export const PAYROLL_CLOCK_FILE =
  process.env.SOLARHR_E2E_PAYROLL_CLOCK ??
  join(tmpdir(), `solarhr-e2e-payroll-clock-${process.env.E2E_PORT ?? 3100}.txt`);

/**
 * The time every screen and the story are shot at: Wednesday 28 October 2026, 10:00 in India. The
 * statutory demo packs cover the tax year 2026-27, so the months of the story (August, September and
 * October 2026) lie inside it; they run out in March 2027 and the story must then move or the packs be
 * extended (see the handoff).
 */
export const NOW = '2026-10-28T04:30:00.000Z';
export const TODAY = '2026-10-28';

/** The prefix of this package's own legal entity, seats and people. */
export const PREFIX = 'WPQ';

/** Invented people of this package (all end in "Demo-Close", the team fixture's own names, or "Demo-Pay"). */
export const PEOPLE = {
  preparer: 'Prema Preparer Demo-Pay',
  verifier: 'Vikram Verifier Demo-Pay',
  approver: 'Anita Approver Demo-Pay',
  payer: 'Pavan Payer Demo-Pay',
  reader: 'Hema Reader Demo-Pay',
  director: 'Meera Rao Demo-Close',
  head: 'Hari Kumar Demo-Close',
  lead: 'Lata Shah Demo-Close',
  asha: 'Asha Pillai Demo-Close',
  bala: 'Bala Menon Demo-Close',
  chetan: 'Chetan Iyer Demo-Close',
  dev: 'Dev Anand Demo-Close',
} as const;

export const GROUP_NAME = `${PREFIX} monthly payroll`;
export const MONTHS = { aug: '2026-08', sep: '2026-09', oct: '2026-10' } as const;
