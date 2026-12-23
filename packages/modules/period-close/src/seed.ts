import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { legalEntities, periodCloseSettings, type Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyPeriodCloseReference } from './reference';
import { registerPeriodCloseModule } from './register';
import { ensurePeriodClosePacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-21): period close's reference data (./reference.ts,
 * with the demo's ids), then the overtime policy pack's invented demo version and, for demo
 * organisations, a cycle for every legal entity. Idempotent. The cycle below is an INVENTED demo
 * value (a period from the 26th to the 25th, sign-off due five days after it ends, reminders
 * three days, one day and on the day before the cut-off): a company enters its own.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:period-close:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export const DEMO_CYCLE = {
  effectiveFrom: '2026-01-26',
  startDay: 26,
  cutOffDays: 5,
  reminderDays: [3, 1, 0],
} as const;

export async function seedPeriodClose(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; cycles: number }> {
  registerPeriodCloseModule();
  const { ctx } = await createReferenceContext(db, orgId, 'period-close', { mode: 'demo' });
  const permissions = await applyPeriodCloseReference(ctx);
  await ensurePeriodClosePacks(db, orgId, { withDemoValues: options.demoData !== false });
  if (options.demoData === false) return { permissions, cycles: 0 };

  let cycles = 0;
  const entities = await db
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.active, true)));
  for (const entity of entities) {
    const inserted = await db
      .insert(periodCloseSettings)
      .values({
        id: demoId(`cycle:${entity.id}`),
        orgId,
        legalEntityId: entity.id,
        ...DEMO_CYCLE,
        reminderDays: [...DEMO_CYCLE.reminderDays],
      })
      .onConflictDoNothing()
      .returning({ id: periodCloseSettings.id });
    cycles += inserted.length;
  }
  return { permissions, cycles };
}
