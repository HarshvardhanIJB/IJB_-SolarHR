import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const ASHA_STATE = join(import.meta.dirname, '.auth', 'asha.json');
export const BALA_STATE = join(import.meta.dirname, '.auth', 'bala.json');
export const LEAD_STATE = join(import.meta.dirname, '.auth', 'lead.json');

/** The prefix of this package's own legal entity and seats (no other package uses it). */
export const PREFIX = 'WTS';
