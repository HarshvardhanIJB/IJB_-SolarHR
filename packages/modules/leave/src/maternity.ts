import { and, eq } from '@solarhr/db/orm';
import { ruleVersions, type Database } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import type { RuleVersion } from '@solarhr/rules';
import { COUNTRY, MATERNITY_PACK } from './constants';

/**
 * The statutory maternity figures, as published by the Maternity Benefit Act. Unverified: the
 * company's lawyer signs them off in the rules studio before they are relied on.
 */
export function maternityVersion(): RuleVersion {
  const figure = (value: string) => ({ kind: 'count' as const, value });
  return {
    id: `${MATERNITY_PACK}:statutory:1`,
    packKey: MATERNITY_PACK,
    effectiveFrom: '2017-04-01',
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: 'Maternity Benefit Act, 1961 (as amended 2017); unverified',
    changeNote: 'Statutory figures entered for review.',
    values: {
      full_weeks: figure('26'),
      reduced_weeks: figure('12'),
      miscarriage_weeks: figure('6'),
      notice_weeks: figure('8'),
    },
  } as RuleVersion;
}

/**
 * Stores the statutory maternity figures when the organisation has none. They are the same for every
 * company and arrive unverified. A version the company retires is not added again. Idempotent.
 */
export async function ensureMaternityFigures(db: Database, orgId: string): Promise<boolean> {
  return withScope(db, systemActor(orgId), async (s) => {
    const [have] = await s.tx
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.packKey, MATERNITY_PACK)));
    if (have) return false;
    await ruleRepository(s).saveVersionRow(maternityVersion(), { origin: 'seed' });
    return true;
  });
}
