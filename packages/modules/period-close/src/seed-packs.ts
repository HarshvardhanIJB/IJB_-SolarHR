import type { Database } from '@solarhr/db';
import { grades, rulePacks, ruleVersions } from '@solarhr/db';
import { and, eq, inArray } from '@solarhr/db/orm';
import { systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import { OVERTIME_PACK } from './constants';
import { demoOvertimeVersion } from './demo-policy';
import { PERIOD_CLOSE_PACKS } from './packs';

/**
 * Makes sure the organisation has the overtime policy pack and (demo organisations only,
 * `withDemoValues`) one approved, unverified demo version when the pack has none yet. Idempotent.
 * Goes through the rules repository, so the pack and version are validated like any other.
 */
export async function ensurePeriodClosePacks(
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
            PERIOD_CLOSE_PACKS.map((pack) => pack.key),
          ),
        ),
      );
    const have = new Set(stored.map((row) => row.key));
    for (const pack of PERIOD_CLOSE_PACKS) {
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
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.packKey, OVERTIME_PACK)));
    if (existing.length > 0) return;
    await repo.saveVersion(demoOvertimeVersion(gradeRows.map((g) => g.code)));
    summary.versionsAdded += 1;
  });
  return summary;
}
