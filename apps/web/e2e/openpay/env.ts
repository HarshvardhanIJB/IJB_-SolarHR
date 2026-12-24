import { join } from 'node:path';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';

export { PAYROLL_CLOCK_FILE };

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const PREPARER_STATE = join(import.meta.dirname, '.auth', 'preparer.json');
export const VERIFIER_STATE = join(import.meta.dirname, '.auth', 'verifier.json');
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');

/** The prefix of this package's own legal entity and seats; every invented name ends in the suffix. */
export const PREFIX = 'WPO';
export const SUFFIX = 'Demo-Opening';

/**
 * The instant every screen is read at: 28 October 2026, 10:00 in India, inside the tax year the
 * demo rule packs cover, so April to September are the earlier months. The web server reads it
 * through the payroll clock file.
 */
export const NOW = '2026-10-28T04:30:00.000Z';

export const PEOPLE = {
  preparer: `Prema Preparer ${SUFFIX}`,
  verifier: `Vikram Verifier ${SUFFIX}`,
  hr: `Hema Hradmin ${SUFFIX}`,
} as const;

/** Each size brings figures for one team member and a statement for another, from nothing. */
export const SEATS = {
  desktop: { figures: 'director', statement: 'lead' },
  phone: { figures: 'head', statement: 'asha' },
} as const;
