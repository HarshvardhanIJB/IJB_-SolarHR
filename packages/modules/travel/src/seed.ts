import { createHash } from 'node:crypto';
import { expenseLedgerMappings, type Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { ADVANCE_LEDGER_KEY, ALLOWANCE_LEDGER_KEY } from './constants';
import { applyTravelReference } from './reference';
import { registerTravelModule } from './register';
import { ensureTravelPacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-42): travel's reference data (./reference.ts, with
 * the demo's ids), then invented ledger names for what only a trip posts to and the travel policy
 * pack's invented demo version. Idempotent. Nothing here is a real company's policy. (The `FARE`
 * expense category the actuals use belongs to the expenses demo data.)
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:travel:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function seedTravel(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number }> {
  registerTravelModule();
  const { ctx } = await createReferenceContext(db, orgId, 'travel', { mode: 'demo' });
  const permissions = await applyTravelReference(ctx);

  if (options.demoData !== false) {
    // Invented ledger names for what only a trip posts to; the categories' ledgers are the expense demo data.
    for (const [key, ledger] of [
      [ADVANCE_LEDGER_KEY, 'Advances to Staff (Demo)'],
      [ALLOWANCE_LEDGER_KEY, 'Travelling - Daily Allowance (Demo)'],
    ] as const) {
      await db
        .insert(expenseLedgerMappings)
        .values({
          id: demoId(`mapping:${key}`),
          orgId,
          mappingKey: key,
          ledger,
          effectiveFrom: '2026-04-01',
        })
        .onConflictDoNothing();
    }
  }

  await ensureTravelPacks(db, orgId, { withDemoValues: options.demoData !== false });
  return { permissions };
}
