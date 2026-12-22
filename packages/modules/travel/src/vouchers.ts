import { eq } from '@solarhr/db/orm';
import { travelPayments } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import type { TripRow } from './trail';

/**
 * The accounts-file number of the next payment of a trip, stored with it. The caller holds the trip's
 * row lock and payments are never removed, so a number is given once.
 */
export async function voucherNumber(
  s: ScopedSession,
  trip: Pick<TripRow, 'id' | 'serial'>,
  kind: 'advance' | 'balance' | 'repayment' | 'payroll',
): Promise<string> {
  const serial = trip.serial ?? trip.id;
  if (kind === 'advance') return `${serial}-ADV`;
  const rows = await s.tx
    .select({ kind: travelPayments.kind })
    .from(travelPayments)
    .where(eq(travelPayments.tripId, trip.id));
  return `${serial}-PAY-${rows.filter((r) => r.kind !== 'advance').length + 1}`;
}
