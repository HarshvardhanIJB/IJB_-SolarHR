import { createHash } from 'node:crypto';
import { offerSettings, type Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyOffersReference } from './reference';
import './register';

/*
 * Demo data of offers (WP-16): offers' reference data (./reference.ts, with the demo's ids and
 * its demo workflow conditions), then the invented validity and reminder settings an administrator
 * edits afterwards. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:offers:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export const DEMO_VALIDITY_DAYS = 7;
export const DEMO_MAX_VALIDITY_DAYS = 30;
export const DEMO_REMINDER_DAYS = [3, 1];

export interface OffersSeedSummary {
  permissions: number;
  workflowsAdded: number;
}

export async function seedOffers(db: Database, orgId: string): Promise<OffersSeedSummary> {
  return db.transaction(async (tx) => {
    const { ctx, result } = await createReferenceContext(
      tx as unknown as Database,
      orgId,
      'offers',
      { mode: 'demo' },
    );
    const permissions = await applyOffersReference(ctx);
    // Only workflows inserted now count (one found already there is recorded as adopted).
    const isWorkflow = (key: string) => key.startsWith('offers:workflow:');
    const workflowsAdded = result.applied.filter(isWorkflow).length;

    await tx
      .insert(offerSettings)
      .values({
        id: demoId('settings'),
        orgId,
        validityDays: DEMO_VALIDITY_DAYS,
        maxValidityDays: DEMO_MAX_VALIDITY_DAYS,
        reminderDays: DEMO_REMINDER_DAYS,
      })
      .onConflictDoNothing();
    return { permissions, workflowsAdded };
  });
}
