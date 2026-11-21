import type { Database } from '@solarhr/db';
import { grades, leaveTypes, rulePacks, ruleVersions } from '@solarhr/db';
import { and, asc, eq, inArray } from '@solarhr/db/orm';
import { systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import { POLICY_PACK } from './constants';
import { demoPolicyVersion } from './demo-policy';
import { LEAVE_PACKS } from './packs';

/**
 * Makes sure the organisation has the leave policy pack and (demo organisations only,
 * `withDemoValues`) one approved, unverified demo version when the pack has none yet. Idempotent.
 * Goes through the rules repository, so the pack and version are validated like any other.
 */
export async function ensureLeavePacks(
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
            LEAVE_PACKS.map((pack) => pack.key),
          ),
        ),
      );
    const have = new Set(stored.map((row) => row.key));
    for (const pack of LEAVE_PACKS) {
      if (have.has(pack.key)) continue;
      await repo.savePack(pack);
      summary.packsAdded += 1;
    }
    if (!options.withDemoValues) return;
    const existing = await s.tx
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.packKey, POLICY_PACK)));
    if (existing.length > 0) return;
    const gradeRows = await s.tx
      .select({ code: grades.code })
      .from(grades)
      .where(eq(grades.orgId, orgId))
      .orderBy(asc(grades.rank));
    const typeRows = await s.tx
      .select({ code: leaveTypes.code, category: leaveTypes.category })
      .from(leaveTypes)
      .where(eq(leaveTypes.orgId, orgId));
    if (typeRows.length === 0) return; // the demo leave types come first (seed.ts)
    // Seed data, so the rules studio's browser-test reset keeps it (it removes only versions made by tests).
    await repo.saveVersionRow(
      demoPolicyVersion(
        gradeRows.map((g) => g.code),
        typeRows.map((t) => ({
          code: t.code,
          category: t.category,
          accrues: ['earned', 'casual', 'sick', 'optional_holiday'].includes(t.category),
        })),
      ),
      { origin: 'seed' },
    );
    summary.versionsAdded += 1;
  });
  return summary;
}
