import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { incentiveSchemes, type Database } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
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

export const stableId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:incentives:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function seedIncentives(
  db: Database,
  orgId: string,
): Promise<{ permissions: number }> {
  return applyIncentivesReference({ db, orgId });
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
