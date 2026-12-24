import { join } from 'node:path';

/** Saved sessions and ids (written by setup.spec.ts, git-ignored). */
const auth = (name: string) => join(import.meta.dirname, '.auth', `${name}.json`);
export const LEAD_STATE = auth('lead');
export const HR_STATE = auth('hr');

/** The prefix of this group's own legal entity, seats and people (removed afterwards). */
export const PREFIX = 'REP';
/** Every invented login of this group ends with the suffix, so cleanup finds them by name. */
export const SUFFIX = 'Demo-Report';
export const LOGINS = { lead: `Lina Lead ${SUFFIX}`, hr: `Hema Hrdesk ${SUFFIX}` } as const;
