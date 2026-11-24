import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
const auth = (name: string) => join(import.meta.dirname, '.auth', `${name}.json`);
export const MAKER_STATE = auth('maker');
export const VERIFIER_STATE = auth('verifier');
export const RELEASER_STATE = auth('releaser');
export const VIEWER_STATE = auth('viewer');
export const ASHA_STATE = auth('asha');
export const BALA_STATE = auth('bala');
export const CHETAN_STATE = auth('chetan');
export const IDS_FILE = auth('ids');

/**
 * The instant the web server treats as "now" for the payroll run: the same as the payroll run's own
 * browser tests (Wednesday 28 October 2026, 10:00 in India), so the two sets of projects can run side
 * by side without moving each other's clock. The statutory demo packs cover August to October 2026.
 */
export const NOW = '2026-10-28T04:30:00.000Z';
export const TODAY = '2026-10-28';

/** The prefix of this package's own legal entity, seats and people. */
export const PREFIX = 'WPY';

/** Invented logins of this package. */
export const LOGINS = {
  maker: 'Prema Preparer Demo-Out',
  verifier: 'Vikram Verifier Demo-Out',
  releaser: 'Rekha Releaser Demo-Out',
  viewer: 'Anita Approver Demo-Out',
} as const;

/** Invented people of the team fixture (the employees are signed in as themselves). */
export const PEOPLE = {
  director: 'Meera Rao Demo-Close',
  head: 'Hari Kumar Demo-Close',
  lead: 'Lata Shah Demo-Close',
  asha: 'Asha Pillai Demo-Close',
  bala: 'Bala Menon Demo-Close',
  chetan: 'Chetan Iyer Demo-Close',
  dev: 'Dev Anand Demo-Close',
} as const;
