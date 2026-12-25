import { join } from 'node:path';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';

export { PAYROLL_CLOCK_FILE };

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const DESKTOP_STATE = join(import.meta.dirname, '.auth', 'desktop.json');
export const PHONE_STATE = join(import.meta.dirname, '.auth', 'phone.json');
export const PAYROLL_STATE = join(import.meta.dirname, '.auth', 'payroll.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');

/** The prefix of this package's own legal entity and seats; every invented name ends in the suffix. */
export const PREFIX = 'WPT';
export const SUFFIX = 'Demo-Taxflow';

/**
 * The instant every screen is read at: 28 October 2026, 10:00 in India, inside the tax year the
 * demo rule packs cover. The web server reads it through the payroll clock file, so no screen
 * depends on the day the tests run.
 */
export const NOW = '2026-10-28T04:30:00.000Z';
export const TAX_YEAR = '2026-27';

/**
 * The two employees are the team fixture's director and head, renamed with this package's suffix:
 * each size declares for a person of its own, from nothing.
 */
export const PEOPLE = {
  desktop: `Meera Rao ${SUFFIX}`,
  phone: `Hari Kumar ${SUFFIX}`,
  payroll: `Pallavi Payroll ${SUFFIX}`,
  hr: `Hema Hradmin ${SUFFIX}`,
} as const;
/** The team member each employee login stands for. */
export const SEATS = { desktop: 'director', phone: 'head' } as const;
