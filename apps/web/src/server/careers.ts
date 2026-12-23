import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { getDb } from './db';

/** The organisation this deployment publishes openings for (`AUTH_ORG_SLUG`). Cached per process. */
const globalForOrg = globalThis as unknown as { solarhrCareersOrg?: Promise<string> | undefined };

export function careersOrgId(): Promise<string> {
  // A failure (before setup there is no organisation yet) is not kept: the next visit asks again.
  globalForOrg.solarhrCareersOrg ??= findOrgIdBySlug(getDb().db, getEnv().AUTH_ORG_SLUG).catch(
    (error: unknown) => {
      globalForOrg.solarhrCareersOrg = undefined;
      throw error;
    },
  );
  return globalForOrg.solarhrCareersOrg;
}
