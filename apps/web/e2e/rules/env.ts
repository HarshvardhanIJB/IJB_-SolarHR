import { join } from 'node:path';

/** Saved session of the shared HR administrator and the fixtures the setup project created (git-ignored). */
export const ADMIN_STATE = join(import.meta.dirname, '.auth', 'admin.json');
export const FIXTURES_FILE = join(import.meta.dirname, '.auth', 'fixtures.json');

export interface Fixtures {
  /** Seeded version ids by version key. */
  seeded: Record<string, string>;
  /** An unsubmitted draft (esi) and one waiting for approval (bonus), made by the "maker" user. */
  draft: string;
  pending: string;
  makerName: string;
}
