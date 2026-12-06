import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
const auth = (name: string) => join(import.meta.dirname, '.auth', `${name}.json`);
export const MAKER_STATE = auth('maker');
export const VERIFIER_STATE = auth('verifier');
export const CONFIRMER_STATE = auth('confirmer');
export const DIRECTOR_STATE = auth('director');
export const IDS_FILE = auth('ids');

/**
 * The instant the web server treats as "now": the same as the payroll run's and payroll outputs' own
 * browser tests (Wednesday 28 October 2026, 10:00 in India), so the sets of projects can run side by side
 * without moving each other's clock.
 */
export const NOW = '2026-10-28T04:30:00.000Z';
export const TODAY = '2026-10-28';

/** The prefix of this package's own legal entity, seats and people. */
export const PREFIX = 'WPS';

/** Invented logins of this package. */
export const LOGINS = {
  maker: 'Prema Preparer Demo-Stat',
  verifier: 'Vikram Verifier Demo-Stat',
  confirmer: 'Hema Confirmer Demo-Stat',
  director: 'Dilip Director Demo-Stat',
} as const;

/** The invented people of the team fixture (members of the filings). */
export const PEOPLE = {
  director: 'Meera Rao Demo-Close',
  head: 'Hari Kumar Demo-Close',
  lead: 'Lata Shah Demo-Close',
  asha: 'Asha Pillai Demo-Close',
  bala: 'Bala Menon Demo-Close',
  chetan: 'Chetan Iyer Demo-Close',
  dev: 'Dev Anand Demo-Close',
} as const;
