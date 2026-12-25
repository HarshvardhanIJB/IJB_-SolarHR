import { join } from 'node:path';

/** Saved session and ids (written by setup.spec.ts, git-ignored). */
const auth = (name: string) => join(import.meta.dirname, '.auth', `${name}.json`);
export const HR_STATE = auth('hr');
export const IDS_FILE = auth('ids');

/** The invented login of this group. */
export const HR_LOGIN = 'Harini HR Demo-Muster';
