import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const ASHA_STATE = join(import.meta.dirname, '.auth', 'asha.json');
export const BALA_STATE = join(import.meta.dirname, '.auth', 'bala.json');
export const CHETAN_STATE = join(import.meta.dirname, '.auth', 'chetan.json');
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');
export const APPROVER_STATE = join(import.meta.dirname, '.auth', 'approver.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');

/** The prefix of this package's own legal entity and seats; every invented name ends in the suffix. */
export const PREFIX = 'WBE';
export const SUFFIX = 'Demo-Cover';

/** The invented people of the story. */
export const PEOPLE = {
  asha: `Asha Pillai ${SUFFIX}`,
  bala: `Bala Menon ${SUFFIX}`,
  chetan: `Chetan Nair ${SUFFIX}`,
  hr: `Hana Hrdesk ${SUFFIX}`,
  approver: `Arun Approver ${SUFFIX}`,
} as const;

/** The dependant each person has on their family list, picked up in the wizard. */
export const FAMILY = {
  asha: { fullName: `Kiran Pillai ${SUFFIX}`, relation: 'Spouse', dateOfBirth: '1992-05-14' },
  bala: { fullName: `Lata Menon ${SUFFIX}`, relation: 'Spouse', dateOfBirth: '1990-02-20' },
  chetan: { fullName: `Divya Nair ${SUFFIX}`, relation: 'Spouse', dateOfBirth: '1995-09-30' },
} as const;

export const POLICY = {
  name: `Group health ${SUFFIX}`,
  insurer: 'Demo Mutual Insurance',
  number: 'DM-BROWSER-1',
} as const;

export const HOSPITAL = 'Sahyadri Demo Hospital';
