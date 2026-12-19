import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const ASHA_STATE = join(import.meta.dirname, '.auth', 'asha.json');
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');
export const APPROVER_STATE = join(import.meta.dirname, '.auth', 'approver.json');
export const PAYER_STATE = join(import.meta.dirname, '.auth', 'payer.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');

/** The prefix of this package's own legal entity and seats; every invented name ends in the suffix. */
export const PREFIX = 'WPL';
export const SUFFIX = 'Demo-Loan';

/** The invented people of the story. */
export const PEOPLE = {
  asha: `Asha Pillai ${SUFFIX}`,
  bala: `Bala Menon ${SUFFIX}`,
  hr: `Hana Hrdesk ${SUFFIX}`,
  approver: `Arun Approver ${SUFFIX}`,
  payer: `Pavan Payer ${SUFFIX}`,
} as const;

/** What the story's two loans say (the screens and the flow assert these words). */
export const STORY = {
  waiting: { principal: 3_000_000n, instalments: 6, purpose: 'Study laptop for evening classes' },
  running: { principal: 6_000_000n, instalments: 6, purpose: 'Family medical expenses' },
  payoutReference: 'NEFT-DEMO-0001',
} as const;
