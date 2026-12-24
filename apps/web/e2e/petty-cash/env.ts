import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
const auth = (name: string) => join(import.meta.dirname, '.auth', `${name}.json`);
export const CUSTODIAN_STATE = auth('custodian');
export const ACCOUNTS_STATE = auth('accounts');
export const DIRECTOR_STATE = auth('director');
/** Who was signed in, and the float the screens read (written by setup). */
export const IDS_FILE = auth('ids');

/** Every invented name of this package ends in the suffix, so cleanup finds exactly its own rows. */
export const SUFFIX = 'Demo-Petty';

export const PEOPLE = {
  custodian: `Kiran Custodian ${SUFFIX}`,
  accounts: `Asha Accounts ${SUFFIX}`,
  director: `Dev Director ${SUFFIX}`,
} as const;
