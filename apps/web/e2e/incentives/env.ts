import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const ASHA_STATE = join(import.meta.dirname, '.auth', 'asha.json');
export const MAKER_STATE = join(import.meta.dirname, '.auth', 'maker.json');
export const VERIFIER_STATE = join(import.meta.dirname, '.auth', 'verifier.json');
export const APPROVER_STATE = join(import.meta.dirname, '.auth', 'approver.json');
export const ENTRY_STATE = join(import.meta.dirname, '.auth', 'entry.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');

/** The prefix of this package's own legal entity and seats; every invented name ends in the suffix. */
export const PREFIX = 'VINCEN';
export const SUFFIX = 'Demo-Inc';

/** The invented people of the story. */
export const PEOPLE = {
  asha: `Asha Pillai ${SUFFIX}`,
  bala: `Bala Menon ${SUFFIX}`,
  maker: `Mira Maker ${SUFFIX}`,
  verifier: `Vera Verifier ${SUFFIX}`,
  approver: `Arun Approver ${SUFFIX}`,
  entry: `Esha Entry ${SUFFIX}`,
} as const;

/**
 * What the story says (the screens and the flow assert these words). A slab scheme of ₹1,000 a unit,
 * monthly from August 2026. August is paid; September is the cycle the flow works through. Incentives
 * work on the real day (the organisation's date), and both periods are long over.
 */
export const STORY = {
  scheme: { code: 'panelsdemo', name: 'Panels installed (invented)' },
  august: { asha: '12', bala: '7.5', ashaPaise: '₹12,000.00', balaPaise: '₹7,500.00' },
  september: { asha: '4', bala: '6', ashaPaise: '₹4,000.00', balaPaise: '₹6,000.00' },
} as const;
