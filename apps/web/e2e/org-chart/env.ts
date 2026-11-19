import { join } from 'node:path';

/** Saved session of the HR administrator the chart tests share (written by setup.spec.ts; the folder is git-ignored). */
export const CHART_ADMIN_STATE = join(
  import.meta.dirname,
  '..',
  'org',
  '.auth',
  'chart-admin.json',
);
