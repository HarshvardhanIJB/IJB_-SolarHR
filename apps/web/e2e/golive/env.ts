import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const ADMIN_STATE = join(import.meta.dirname, '.auth', 'admin.json');
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');

/** Every invented login of this group ends with the suffix, so cleanup finds them by name. */
export const SUFFIX = 'Demo-Migrate';
export const PEOPLE = {
  admin: `Arun Admin ${SUFFIX}`,
  hr: `Hana Hrdesk ${SUFFIX}`,
} as const;

/** Marks the backup rows this group inserts (in `manifest` and `error`), so cleanup removes only them. */
export const MARK = 'e2e-migration';
