import { join } from 'node:path';

/** Saved session of the HR administrator the pipeline screen checks share (written by setup.spec.ts; the folder is git-ignored). */
export const PIPELINE_HR_STATE = join(
  import.meta.dirname,
  '..',
  'org',
  '.auth',
  'pipeline-hr.json',
);

/** The demo opening of the hiring seed that the pipeline tests work on. */
export const DEMO_SLUG = 'quality-engineer-ahmedabad-demo';
