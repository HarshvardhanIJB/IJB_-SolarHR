import { join } from 'node:path';

/** Saved session of the HR administrator the hiring screen checks share (written by setup.spec.ts; the folder is git-ignored). */
export const HIRING_ADMIN_STATE = join(
  import.meta.dirname,
  '..',
  'org',
  '.auth',
  'hiring-admin.json',
);
