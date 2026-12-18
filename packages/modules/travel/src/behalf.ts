import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { and, eq } from '@solarhr/db/orm';
import { employments } from '@solarhr/db';
import { orgToday } from '@solarhr/module-expenses';
import { REASON_MAX, REASON_MIN } from './constants';
import { now as clockNow } from './clock';
import { readableTrip } from './access';
import { refusePayer, tripApprovers } from './approvers';
import { travelPermissions as p } from './permissions';
import { policyBook, readAdvancePolicy, resolvePolicy } from './policy';
import { isStale } from './pure';
import { assertFinance, handIn } from './settlement';
import type { Behalf, TripRow } from './trail';
import { endAsCancelled, travelled } from './trips';

/*
 * Steps only the traveller takes, taken by Finance for them once they have left, or once their advance
 * is older than the stale limit: otherwise an advance held by someone who does nothing stays open for
 * good. Each needs a reason and is audited with it. Whoever takes one does not confirm the figures, and
 * the approvals that a traveller's own step would need are still asked.
 */

/**
 * Whether the person has left: a job of theirs has ended and none covers today. Records that are merely
 * missing do not count.
 */
async function hasLeft(s: ScopedSession, personId: string, today: string): Promise<boolean> {
  const jobs = await s.tx
    .select({ from: employments.startDate, to: employments.endDate })
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.personId, personId)));
  const covered = jobs.some((j) => j.from <= today && (j.to === null || j.to >= today));
  return !covered && jobs.some((j) => j.to !== null && j.to < today);
}

/** Why finance may act for the traveller today, or null. An unreadable policy makes nothing stale. */
export async function behalfWhy(
  s: ScopedSession,
  trip: Pick<TripRow, 'personId' | 'advancePaidOn' | 'startsOn'>,
  today: string,
): Promise<Behalf['why'] | null> {
  if (await hasLeft(s, trip.personId, today)) return 'left';
  if (!trip.advancePaidOn) return null;
  const policy = readAdvancePolicy(resolvePolicy(await policyBook(s), trip.startsOn ?? today));
  return isStale(trip.advancePaidOn, today, policy.staleDays) ? 'stale' : null;
}

async function behalfTrip(s: ScopedSession, tripId: string, given: string, at: Date) {
  const me = assertFinance(s);
  const trip = await readableTrip(s, tripId, p['travel.payment.record'], true);
  const refused = refusePayer(me, trip, await tripApprovers(s, trip));
  if (refused) throw new AccessDeniedError(refused);
  const reason = given.trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX)
    throw new ValidationError('errors.travel.behalfReason');
  const why = await behalfWhy(s, trip, await orgToday(s, at));
  if (!why) throw new ConflictError('errors.travel.behalfNotYet');
  return { trip, reason, behalf: { why } satisfies Behalf };
}

export async function cancelOnBehalf(
  s: ScopedSession,
  tripId: string,
  input: { reason: string },
  options: { now?: Date } = {},
): Promise<TripRow> {
  const at = options.now ?? clockNow();
  const { trip, reason, behalf } = await behalfTrip(s, tripId, input.reason, at);
  // A trip still being decided is left to its approver.
  if (!['approved', 'advance_paid'].includes(trip.status))
    throw new ConflictError('errors.travel.cannotCancel');
  return endAsCancelled(s, trip, reason, at, behalf);
}

export async function travelledOnBehalf(
  s: ScopedSession,
  tripId: string,
  input: { startOn: string; returnOn: string; reason: string },
  options: { now?: Date } = {},
): Promise<TripRow> {
  const at = options.now ?? clockNow();
  const { trip, reason, behalf } = await behalfTrip(s, tripId, input.reason, at);
  return travelled(s, trip, { ...input, reason }, at, behalf);
}

/** Hands in what the traveller entered, or closes without it (`leaveOutBills`). */
export async function handInOnBehalf(
  s: ScopedSession,
  tripId: string,
  input: { reason: string; leaveOutBills?: boolean | undefined },
  options: { now?: Date } = {},
): Promise<TripRow> {
  const at = options.now ?? clockNow();
  const { trip, reason, behalf } = await behalfTrip(s, tripId, input.reason, at);
  return handIn(s, trip, reason, at, { ...behalf, leaveOutBills: input.leaveOutBills });
}
