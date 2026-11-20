import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { getDb } from './db';

/** The organisation this deployment publishes openings for (`AUTH_ORG_SLUG`). Cached per process. */
const globalForOrg = globalThis as unknown as { solarhrCareersOrg?: Promise<string> };

export function careersOrgId(): Promise<string> {
  globalForOrg.solarhrCareersOrg ??= findOrgIdBySlug(getDb().db, getEnv().AUTH_ORG_SLUG);
  return globalForOrg.solarhrCareersOrg;
}
