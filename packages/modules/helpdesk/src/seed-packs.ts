import { and, eq, inArray } from '@solarhr/db/orm';
import { ruleVersions, type Database } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import { HELPDESK_DEFAULTS, HELPDESK_PACKS, POSH_DEFAULTS } from './packs';

/**
 * The demo organisation's time limits: one approved, unverified version of each pack (the packs
 * themselves are reference data). A real site's administrator enters the first version with the
 * organisation's lawyer; until then a complaint is refused in words. Idempotent.
 */
export async function ensureHelpdeskDemoLimits(
  db: Database,
  orgId: string,
): Promise<{ versionsAdded: number }> {
  const summary = { versionsAdded: 0 };
  await withScope(db, systemActor(orgId), async (s) => {
    const repo = ruleRepository(s);
    const keys = HELPDESK_PACKS.map((pack) => pack.key);
    const versions = await s.tx
      .select({ packKey: ruleVersions.packKey })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, orgId), inArray(ruleVersions.packKey, keys)));
    const have = new Set(versions.map((row) => row.packKey));
    for (const version of [POSH_DEFAULTS, HELPDESK_DEFAULTS]) {
      if (have.has(version.packKey)) continue;
      await repo.saveVersion(version);
      summary.versionsAdded += 1;
    }
  });
  return summary;
}
