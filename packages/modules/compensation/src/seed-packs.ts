import type { Database } from '@solarhr/db';
import { rulePacks, ruleVersions, grades } from '@solarhr/db';
import { and, eq, inArray } from '@solarhr/db/orm';
import { systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import { demoPolicyVersions } from './demo-policy';
import {
  COMPENSATION_PACKS,
  GRADE_ALLOWANCES_PACK,
  GRADE_POLICY_PACK,
  SALARY_BAND_PACK,
} from './packs';

/**
 * Makes sure the organisation has the three company-policy packs, and (demo organisations only,
 * `withDemoValues`) one approved, unverified demo version of each when the pack has no version
 * yet. Idempotent. Packs go through the rules repository, so they are validated like any pack.
 * The packs themselves are reference data (./reference.ts adds each once); the demo seed calls
 * this after it for the demo versions.
 */
export async function ensureCompensationPacks(
  db: Database,
  orgId: string,
  options: { withDemoValues?: boolean } = {},
): Promise<{ packsAdded: number; versionsAdded: number }> {
  const summary = { packsAdded: 0, versionsAdded: 0 };
  await withScope(db, systemActor(orgId), async (s) => {
    const repo = ruleRepository(s);
    const stored = await s.tx
      .select({ key: rulePacks.key })
      .from(rulePacks)
      .where(
        and(
          eq(rulePacks.orgId, orgId),
          inArray(
            rulePacks.key,
            COMPENSATION_PACKS.map((p) => p.key),
          ),
        ),
      );
    const have = new Set(stored.map((r) => r.key));
    for (const pack of COMPENSATION_PACKS) {
      if (have.has(pack.key)) continue;
      await repo.savePack(pack);
      summary.packsAdded += 1;
    }
    if (!options.withDemoValues) return;
    const gradeRows = await s.tx
      .select({ code: grades.code })
      .from(grades)
      .where(eq(grades.orgId, orgId))
      .orderBy(grades.rank);
    const existing = await s.tx
      .select({ key: ruleVersions.packKey })
      .from(ruleVersions)
      .where(
        and(
          eq(ruleVersions.orgId, orgId),
          inArray(ruleVersions.packKey, [
            SALARY_BAND_PACK,
            GRADE_ALLOWANCES_PACK,
            GRADE_POLICY_PACK,
          ]),
        ),
      );
    const done = new Set(existing.map((r) => r.key));
    for (const version of demoPolicyVersions(gradeRows.map((g) => g.code))) {
      if (done.has(version.packKey)) continue;
      // Seed data, so the rules studio's browser-test reset keeps it (it removes only versions made by tests).
      await repo.saveVersionRow(version, { origin: 'seed' });
      summary.versionsAdded += 1;
    }
  });
  return summary;
}
