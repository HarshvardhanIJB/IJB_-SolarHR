import type { Database } from '@solarhr/db';
import { grades, rulePacks, ruleVersions } from '@solarhr/db';
import { and, eq, inArray } from '@solarhr/db/orm';
import { systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import { LATE_PACK, POLICY_PACK } from './constants';
import { demoLateVersion, demoPolicyVersion } from './demo-policy';
import { ATTENDANCE_PACKS } from './packs';

/**
 * Makes sure the organisation has the attendance policy pack and (demo organisations only,
 * `withDemoValues`) one approved, unverified demo version when the pack has none yet. Idempotent.
 * Goes through the rules repository, so the pack and version are validated like any other.
 * The pack itself is reference data (./reference.ts adds it once); the demo seed calls this after
 * it for the demo version.
 */
export async function ensureAttendancePacks(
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
            ATTENDANCE_PACKS.map((pack) => pack.key),
          ),
        ),
      );
    const have = new Set(stored.map((row) => row.key));
    for (const pack of ATTENDANCE_PACKS) {
      if (have.has(pack.key)) continue;
      await repo.savePack(pack);
      summary.packsAdded += 1;
    }
    if (!options.withDemoValues) return;
    const hasVersion = async (packKey: string) =>
      (
        await s.tx
          .select({ id: ruleVersions.id })
          .from(ruleVersions)
          .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.packKey, packKey)))
          .limit(1)
      ).length > 0;
    if (!(await hasVersion(POLICY_PACK))) {
      const gradeRows = await s.tx
        .select({ code: grades.code })
        .from(grades)
        .where(eq(grades.orgId, orgId))
        .orderBy(grades.rank);
      await repo.saveVersion(demoPolicyVersion(gradeRows.map((g) => g.code)));
      summary.versionsAdded += 1;
    }
    if (!(await hasVersion(LATE_PACK))) {
      await repo.saveVersion(demoLateVersion());
      summary.versionsAdded += 1;
    }
  });
  return summary;
}
