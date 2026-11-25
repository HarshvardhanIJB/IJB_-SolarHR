import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const ASHA_STATE = join(import.meta.dirname, '.auth', 'asha.json');
export const LEAD_STATE = join(import.meta.dirname, '.auth', 'lead.json');
export const VERIFIER_STATE = join(import.meta.dirname, '.auth', 'verifier.json');
export const FINANCE_STATE = join(import.meta.dirname, '.auth', 'finance.json');
export const PAYER_STATE = join(import.meta.dirname, '.auth', 'payer.json');
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');
export const CLOCK_BACKUP = join(import.meta.dirname, '.auth', 'payroll-clock.backup');

/**
 * Files holding the instant the web server treats as "now" for expenses and for payroll (the server
 * reads them when EXPENSES_TEST_CLOCK_FILE / PAYROLL_TEST_CLOCK_FILE name them, outside production
 * only). This package's own file for expenses: moving it never moves another package's clock.
 */
export const EXPENSES_CLOCK_FILE =
  process.env.SOLARHR_E2E_EXPENSES_CLOCK ??
  join(tmpdir(), `solarhr-e2e-expenses-clock-${process.env.E2E_PORT ?? 3100}.txt`);

/**
 * The time every screen and the story are shot at: Monday 28 September 2026, 10:00 in India. The
 * statutory demo packs cover the tax year 2026-27, so the August 2026 run of the story lies inside it.
 */
export const NOW = '2026-09-28T04:30:00.000Z';
export const TODAY = '2026-09-28';

/** The prefix of this package's own legal entity and seats; every invented name ends in the suffix. */
export const PREFIX = 'WPE';
export const SUFFIX = 'Demo-Exp';

/** The invented people of the story. */
export const PEOPLE = {
  asha: `Asha Pillai ${SUFFIX}`,
  bala: `Bala Menon ${SUFFIX}`,
  chetan: `Chetan Iyer ${SUFFIX}`,
  lead: `Lata Shah ${SUFFIX}`,
  verifier: `Vera Verifier ${SUFFIX}`,
  finance: `Fiona Finance ${SUFFIX}`,
  payer: `Pavan Payer ${SUFFIX}`,
  hr: `Hana Hrdesk ${SUFFIX}`,
  preparer: `Prema Preparer ${SUFFIX}`,
  runVerifier: `Rohan Runcheck ${SUFFIX}`,
} as const;

/** What the three bills of the story say (the browser types them; the database test uses the same numbers). */
export const STORY_BILLS = [
  {
    date: '2026-09-21',
    category: 'Local travel',
    vendor: 'Demo Cabs',
    what: 'Cab to the site',
    amount: '1200',
  },
  {
    date: '2026-09-22',
    category: 'Meals',
    vendor: 'Demo Cafe',
    what: 'Team lunch at the site',
    amount: '1450',
  },
  {
    date: '2026-09-23',
    category: 'Lodging',
    vendor: 'Demo Lodge',
    what: 'One night near the site',
    amount: '6000',
  },
] as const;
