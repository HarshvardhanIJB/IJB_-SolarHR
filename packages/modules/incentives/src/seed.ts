import { and, eq } from '@solarhr/db/orm';
import { incentiveSchemes, type Database } from '@solarhr/db';
import { createReferenceContext, systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import type { RuleVersion } from '@solarhr/rules';
import { COUNTRY, packKeyOf } from './constants';
import { DEMO_EFFECTIVE_FROM, DEMO_SCHEMES, DEMO_SOURCE } from './demo-schemes';
import { stableId } from './ids';
import { schemePack } from './packs';
import { applyIncentivesReference } from './reference';
import { registerIncentivesModule } from './register';
import { specToValues } from './spec';

/*
 * The incentives module's data, in two functions. `seedIncentives` is reference data any installation
 * needs: permissions on the starter roles, the two approval routes, the statement template and the
 * salary component incentives are paid under. `seedIncentivesDemo` adds invented demo schemes (one of
 * each kind). Both are idempotent.
 */

export async function seedIncentives(
  db: Database,
  orgId: string,
): Promise<{ permissions: number }> {
  registerIncentivesModule();
  const { ctx } = await createReferenceContext(db, orgId, 'incentives', { mode: 'demo' });
  return { permissions: await applyIncentivesReference(ctx) };
}

/** Invented demo schemes, one of each kind, each with one approved version. Needs `seedIncentives` first. */
export async function seedIncentivesDemo(
  db: Database,
  orgId: string,
): Promise<{ schemes: number }> {
  registerIncentivesModule();
  let schemes = 0;
  await withScope(db, systemActor(orgId), async (s) => {
    const repo = ruleRepository(s);
    for (const demo of DEMO_SCHEMES) {
      const [have] = await s.tx
        .select({ id: incentiveSchemes.id })
        .from(incentiveSchemes)
        .where(and(eq(incentiveSchemes.orgId, orgId), eq(incentiveSchemes.code, demo.code)));
      if (have) continue;
      await repo.savePack(schemePack(demo.kind, demo.code, demo.name));
      const version: RuleVersion = {
        id: `${packKeyOf(demo.code)}:demo:1`,
        packKey: packKeyOf(demo.code),
        effectiveFrom: DEMO_EFFECTIVE_FROM,
        scope: { country: COUNTRY },
        status: 'approved',
        verified: false,
        source: DEMO_SOURCE,
        changeNote: 'Invented demo values.',
        values: specToValues(demo.kind, demo.spec),
      };
      // Seed data, so the rules studio's browser-test reset keeps it.
      await repo.saveVersionRow(version, { origin: 'seed' });
      await s.tx.insert(incentiveSchemes).values({
        id: stableId(`scheme:${demo.code}`),
        orgId,
        code: demo.code,
        name: demo.name,
        kind: demo.kind,
        packKey: packKeyOf(demo.code),
        description: 'Demo scheme: the values are invented.',
      });
      schemes += 1;
    }
  });
  return { schemes };
}
