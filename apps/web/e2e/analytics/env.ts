import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions of the analytics checks (written by setup.spec.ts; the folder is git-ignored). */
export const ANALYTICS_HR_STATE = auth('analytics-hr.json');
export const ANALYTICS_MANAGER_STATE = auth('analytics-manager.json');
/** The ids the setup made, read by the specs. */
export const ANALYTICS_ENV_FILE = auth('analytics-env.json');

/** Invented people of this package. */
export const PEOPLE = { hr: 'Hema Demo-Analytics', manager: 'Manoj Demo-Analytics' } as const;

/** This package's rows are named so that its cleanup removes exactly them. */
export const REQUISITIONS = { a: 'REQ/E2E-AN/0001', b: 'REQ/E2E-AN/0002' } as const;
export const PHONE_PREFIX = '+91900008800';

/** A period in which only this package's data has events. */
export const PERIOD = 'from=2026-03-01&to=2026-05-31';
export const overview = (extra = '') => `/staff/hiring/analytics?${PERIOD}${extra}`;
export const detail = (measure: string, extra = '') =>
  `/staff/hiring/analytics/${measure}?${PERIOD}${extra}`;

export interface AnalyticsRunEnv {
  requisitionA: string;
  requisitionB: string;
}
