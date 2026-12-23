import { and, eq, inArray } from '@solarhr/db/orm';
import { rulePacks, ruleVersions, type Database } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import { HELPDESK_DEFAULTS, HELPDESK_PACKS, POSH_DEFAULTS } from './packs';

/**
 * Makes sure the organisation has the two policy packs and their unverified default versions.
 * Idempotent; goes through the rules repository, so everything is validated like any other rule.
 */
export async function ensureHelpdeskPacks(
  db: Database,
  orgId: string,
): Promise<{ packsAdded: number; versionsAdded: number }> {
  const summary = { packsAdded: 0, versionsAdded: 0 };
  await withScope(db, systemActor(orgId), async (s) => {
    const repo = ruleRepository(s);
    const keys = HELPDESK_PACKS.map((pack) => pack.key);
    const stored = await s.tx
      .select({ key: rulePacks.key })
      .from(rulePacks)
      .where(and(eq(rulePacks.orgId, orgId), inArray(rulePacks.key, keys)));
    const have = new Set(stored.map((row) => row.key));
    for (const pack of HELPDESK_PACKS) {
      if (have.has(pack.key)) continue;
      await repo.savePack(pack);
      summary.packsAdded += 1;
    }
    const versions = await s.tx
      .select({ packKey: ruleVersions.packKey })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, orgId), inArray(ruleVersions.packKey, keys)));
    const haveVersion = new Set(versions.map((row) => row.packKey));
    for (const version of [POSH_DEFAULTS, HELPDESK_DEFAULTS]) {
      if (haveVersion.has(version.packKey)) continue;
      await repo.saveVersion(version);
      summary.versionsAdded += 1;
    }
  });
  return summary;
}
