import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
const auth = (name: string) => join(import.meta.dirname, '.auth', `${name}.json`);
export const MAKER_STATE = auth('maker');
export const VERIFIER_STATE = auth('verifier');
export const APPROVER_STATE = auth('approver');
export const CHETAN_STATE = auth('chetan');
export const IDS_FILE = auth('ids');

/**
 * The instant the web server treats as "now": the payroll story's own (Wednesday 28 October 2026,
 * 10:00 in India), read from the payroll run's clock file, so this set of projects can run beside the
 * other payroll packages without moving their clock.
 */
export const NOW = '2026-10-28T04:30:00.000Z';
export const TODAY = '2026-10-28';

/** The prefix of this package's own legal entity, seats and people (PAN letter "D", its own bank numbers). */
export const PREFIX = 'WPF';

/** Invented logins of this package. */
export const LOGINS = {
  maker: 'Prema Preparer Demo-Fnf',
  verifier: 'Vikram Verifier Demo-Fnf',
  approver: 'Anita Approver Demo-Fnf',
  chetan: 'Chetan Leaver Demo-Fnf',
} as const;

/** The invented people of the team fixture. */
export const PEOPLE = {
  director: 'Meera Rao Demo-Close',
  head: 'Hari Kumar Demo-Close',
  lead: 'Lata Shah Demo-Close',
  asha: 'Asha Pillai Demo-Close',
  bala: 'Bala Menon Demo-Close',
  chetan: 'Chetan Iyer Demo-Close',
  dev: 'Dev Anand Demo-Close',
} as const;

/** Asha's revised annual pay from August 2026 (paise; invented): ₹3,00,000, ₹25,000 a month. */
export const ASHA_REVISED_ANNUAL = '30000000';
