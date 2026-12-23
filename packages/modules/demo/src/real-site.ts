import { eq, sql } from '@solarhr/db/orm';
import { orgs, type Database } from '@solarhr/db';
import {
  applyReferenceForRealSite,
  describeReferenceResult,
  isDemoDatabase,
  type ReferenceResult,
} from '@solarhr/core';
import { backupConfigFrom, releaseBackupWarning } from '@solarhr/module-backup';
import { referenceModules } from './reference-modules';

/*
 * The release step of a real site (DEMO_MODE off): after the migration, every module's reference
 * data is applied to the deployment's organisation, in one transaction, adding only what the
 * reference ledger does not have yet. Nothing invented is ever applied. Before the setup screen
 * has been used there is no organisation: the release says so and succeeds.
 */

export type RealReleaseOutcome =
  | { status: 'demo-database' }
  | { status: 'wrong-slug' }
  | { status: 'waiting-for-setup'; setupCodeSet: boolean }
  | { status: 'applied'; result: ReferenceResult; setupCodeSet: boolean };

export async function realSiteRelease(
  db: Database,
  options: { slug: string; setupCodeSet: boolean },
): Promise<RealReleaseOutcome> {
  if (await isDemoDatabase(db)) return { status: 'demo-database' };
  const [org] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, options.slug));
  if (!org) {
    // Organisations exist but none is this deployment's: a wrong AUTH_ORG_SLUG, never "not set up".
    const [any] = await db.select({ id: orgs.id }).from(orgs).limit(1);
    if (any) return { status: 'wrong-slug' };
    return { status: 'waiting-for-setup', setupCodeSet: options.setupCodeSet };
  }
  const result = await db.transaction(async (tx) => {
    // Two releases at once wait for each other here instead of colliding on the ledger.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`solarhr:reference:${org.id}`}))`);
    return applyReferenceForRealSite(
      tx as unknown as Database,
      org.id,
      referenceModules(),
      'release',
    );
  });
  return { status: 'applied', result, setupCodeSet: options.setupCodeSet };
}

/** What the release log says about it: counts by kind, never a value. */
export function realReleaseLines(outcome: RealReleaseOutcome): { info: string[]; warn: string[] } {
  switch (outcome.status) {
    case 'demo-database':
      return {
        info: ['[release] demo mode is off on a demo database: no demo data, no reference data'],
        warn: [],
      };
    case 'wrong-slug':
      return {
        info: [],
        warn: [
          '[release] STOPPED: no organisation matches AUTH_ORG_SLUG, but this database holds one. Set AUTH_ORG_SLUG to its short name and deploy again',
        ],
      };
    case 'waiting-for-setup':
      return outcome.setupCodeSet
        ? {
            info: [
              '[release] real site, not set up yet: open /setup on the site and enter the setup code',
            ],
            warn: [],
          }
        : {
            info: [],
            warn: [
              '[release] WARNING: real site, not set up yet, and SETUP_CODE is not set: set it (docs/DEPLOY.md), deploy, then open /setup',
            ],
          };
    case 'applied':
      return {
        info: [`[release] real site: ${describeReferenceResult(outcome.result)}; demo data: none`],
        warn: [
          ...(outcome.setupCodeSet
            ? [
                '[release] WARNING: SETUP_CODE is still set after setup: delete the variable (it is no longer used)',
              ]
            : []),
          // A real site with no backup says so, loudly, on every release (nothing about a value).
          ...[releaseBackupWarning(backupConfigFrom())].filter(
            (line): line is string => line !== null,
          ),
        ],
      };
  }
}
