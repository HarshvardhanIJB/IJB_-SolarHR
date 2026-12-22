import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const ASHA_STATE = join(import.meta.dirname, '.auth', 'asha.json');
export const BALA_STATE = join(import.meta.dirname, '.auth', 'bala.json');
export const LEAD_STATE = join(import.meta.dirname, '.auth', 'lead.json');
export const VERIFIER_STATE = join(import.meta.dirname, '.auth', 'verifier.json');
export const FINANCE_STATE = join(import.meta.dirname, '.auth', 'finance.json');
export const PAYER_STATE = join(import.meta.dirname, '.auth', 'payer.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');

/**
 * File holding the instant the web server treats as "now" for trips (the server reads it when
 * TRAVEL_TEST_CLOCK_FILE names it, outside production only). This package's own: moving it never moves
 * another package's clock. Claims of actuals read the expenses clock file, which this group pins too.
 */
export const TRAVEL_CLOCK_FILE =
  process.env.SOLARHR_E2E_TRAVEL_CLOCK ??
  join(tmpdir(), `solarhr-e2e-travel-clock-${process.env.E2E_PORT ?? 3100}.txt`);

/** The time every flow starts at: Monday 28 September 2026, 10:00 in India (inside the demo policy's year). */
export const NOW = '2026-09-28T04:30:00.000Z';
export const TODAY = '2026-09-28';

/** The prefix of this package's own legal entity and seats; every invented name ends in the suffix. */
export const PREFIX = 'WPV';
export const SUFFIX = 'Demo-Trv';

/** The invented people of the story. */
export const PEOPLE = {
  asha: `Asha Pillai ${SUFFIX}`,
  bala: `Bala Menon ${SUFFIX}`,
  lead: `Lata Shah ${SUFFIX}`,
  verifier: `Vera Verifier ${SUFFIX}`,
  finance: `Fiona Finance ${SUFFIX}`,
  payer: `Pavan Payer ${SUFFIX}`,
} as const;
