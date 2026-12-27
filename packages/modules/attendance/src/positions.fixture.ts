import { eq } from '@solarhr/db/orm';
import { attendanceLocationSettings } from '@solarhr/db';
import { ruleRepository } from '@solarhr/module-rules';
import { systemActor, withScope } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { POLICY_PACK } from './constants';
import { demoPolicyVersion } from './demo-policy';

/*
 * Test fixture: from 1 October 2026 the grades L4 and L5 have the location check the test asks
 * for (the demo version, which checks neither, ends the day before).
 */
export async function checkLocationFromOctober(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  modes: { L4: 'off' | 'flag' | 'refuse'; L5: 'off' | 'flag' | 'refuse' },
): Promise<void> {
  await withScope(t.client.db, systemActor(t.orgId), async (s) => {
    const repo = ruleRepository(s);
    const demo = demoPolicyVersion([
      'C-SUITE',
      'L1',
      'L2',
      'L3',
      'L4',
      'L5',
      'L6',
      'L7',
      'L8',
      'L9',
    ]);
    await repo.saveVersion({ ...demo, effectiveTo: '2026-09-30' });
    const next = structuredClone(demo);
    next.id = `${POLICY_PACK}:test:location`;
    next.effectiveFrom = '2026-10-01';
    next.changeNote = 'Test fixture.';
    const field = next.values.location_check as { rows: { keys: string[]; value: string }[] };
    for (const [grade, mode] of Object.entries(modes)) {
      field.rows.find((row) => row.keys[0] === grade)!.value = mode;
    }
    const selfie = next.values.selfie as { rows: { keys: string[]; value: string }[] };
    for (const row of selfie.rows) row.value = 'off';
    await repo.saveVersion(next);
  });
}

/** Sets the retention period directly, for tests that are not about how it is changed. */
export async function retentionOf(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  days: number,
): Promise<void> {
  await t.client.db
    .update(attendanceLocationSettings)
    .set({ retentionDays: days, pendingRetentionDays: null })
    .where(eq(attendanceLocationSettings.orgId, t.orgId));
}
