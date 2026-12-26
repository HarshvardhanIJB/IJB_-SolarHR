import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { ruleVersions, type Database } from '@solarhr/db';
import { createReferenceContext, systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import { demoAbsencePolicy } from './absence/policy';
import { ABSENCE_POLICY_PACK, POLICY_PACK } from './constants';
import { DEMO_EFFECTIVE_FROM, demoOffboardingPolicy } from './policy';
import { applyOffboardingReference } from './reference';
import { registerOffboardingModule } from './register';

/*
 * Demo data of the offboarding module: offboarding's reference data (./reference.ts, with the
 * demo's ids and its letter templates described as demo wording), then the policy pack's invented
 * demo version for a demo organisation, seeded with origin `seed` so the rules tests' reset keeps
 * it. Idempotent.
 */

export const demoOffboardingId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:offboarding:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function seedOffboarding(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; templates: number; versions: number }> {
  registerOffboardingModule();
  const demoData = options.demoData ?? true;
  const summary = { permissions: 0, templates: 0, versions: 0 };

  const { ctx } = await createReferenceContext(db, orgId, 'offboarding', { mode: 'demo' });
  const applied = await applyOffboardingReference(ctx);
  summary.permissions = applied.permissions;
  summary.templates = applied.templates;

  if (!demoData) return summary;
  await withScope(db, systemActor(orgId), async (s) => {
    const packs = [
      [POLICY_PACK, demoOffboardingPolicy()],
      [ABSENCE_POLICY_PACK, demoAbsencePolicy(DEMO_EFFECTIVE_FROM)],
    ] as const;
    for (const [pack, version] of packs) {
      const versions = await s.tx
        .select({ id: ruleVersions.id })
        .from(ruleVersions)
        .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.packKey, pack)));
      if (versions.length === 0) {
        await ruleRepository(s).saveVersionRow(version, { origin: 'seed' });
        summary.versions += 1;
      }
    }
  });
  return summary;
}
