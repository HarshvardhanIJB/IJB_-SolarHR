import { join } from 'node:path';

/** Saved session of the shared HR administrator (written by setup.spec.ts, git-ignored). */
export const ADMIN_STATE = join(import.meta.dirname, '.auth', 'admin.json');
