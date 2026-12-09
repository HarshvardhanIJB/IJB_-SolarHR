import { and, asc, eq, inArray, ne } from '@solarhr/db/orm';
import { employmentDetails, employments, settlements } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { continuousServiceStarts } from '@solarhr/module-org';
import { trustedSession, unsealJson } from './context';
import { SEAL } from './constants';
import {
  bonusPayer,
  continuousServiceStart,
  type EmploymentSpan,
  type PayerSettlement,
} from './pure';

/*
 * The first day of a person's continuous service, for gratuity, bonus and settlement service, and
 * whether gratuity was already paid for it. An employment row's start date is not that: after a seat
 * move the live row starts in the new seat, and a rehire after a gap starts new service.
 * One answer for a mover: the seats of one employment are folded together by org's
 * `continuousServiceStarts` (WP-55: the closed rows a move leaves name the live row in
 * `continued_by_employment_id`), so the live row counts from its first seat; this module's rule
 * (`pure/service.ts`) then joins a rehire that starts the day after an earlier employment ended.
 * The people module's date of joining wins when it lies inside that chain. Read as trusted code
 * after the caller's checks.
 */

export interface ServiceOf {
  start: string;
  /** Employment rows of the continuous service. */
  chain: string[];
}

export async function serviceStarts(
  s: ScopedSession,
  anchors: readonly { personId: string; employmentId: string }[],
  asOf: string,
): Promise<Map<string, ServiceOf>> {
  const out = new Map<string, ServiceOf>();
  const personIds = [...new Set(anchors.map((a) => a.personId))];
  if (personIds.length === 0) return out;
  const t = trustedSession(s);
  const all = await t.tx
    .select({
      id: employments.id,
      personId: employments.personId,
      start: employments.startDate,
      end: employments.endDate,
      continuedBy: employments.continuedByEmploymentId,
      doj: employmentDetails.dateOfJoining,
    })
    .from(employments)
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(and(eq(employments.orgId, s.actor.orgId), inArray(employments.personId, personIds)))
    .orderBy(asc(employments.startDate));
  // One row per employment: the seats a move closed fold into the live row, from its first seat.
  const rows = all.filter((r) => r.continuedBy === null);
  const since = await continuousServiceStarts(
    t.tx,
    s.actor.orgId,
    rows.map((r) => r.id),
  );
  for (const anchor of anchors) {
    const mine = rows.filter((r) => r.personId === anchor.personId);
    const spans: EmploymentSpan[] = mine.map((r) => ({
      id: r.id,
      start: since.get(r.id) ?? r.start,
      end: r.end,
      // The seat held since: the date of joining stays accepted up to it, as before a move.
      seatStart: r.start,
    }));
    const doj = mine.find((r) => r.id === anchor.employmentId)?.doj ?? null;
    const found = continuousServiceStart(spans, anchor.employmentId, asOf, doj);
    if (found) out.set(anchor.personId, found);
  }
  return out;
}

export async function serviceOf(
  s: ScopedSession,
  anchor: { personId: string; employmentId: string },
  asOf: string,
): Promise<ServiceOf | null> {
  return (await serviceStarts(s, [anchor], asOf)).get(anchor.personId) ?? null;
}

/** Gratuity already paid by another settlement of the same continuous service. */
export async function gratuityPaidFor(
  s: ScopedSession,
  input: { settlementId: string; chain: readonly string[] },
): Promise<boolean> {
  if (input.chain.length === 0) return false;
  const t = trustedSession(s);
  const earlier = await t.tx
    .select({ resultEnc: settlements.resultEnc })
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, s.actor.orgId),
        inArray(settlements.employmentId, [...input.chain]),
        ne(settlements.id, input.settlementId),
        eq(settlements.status, 'paid'),
      ),
    );
  for (const r of earlier) {
    if (!r.resultEnc) continue;
    const result = await unsealJson<{ gratuity: { amount: bigint } | null }>(
      t,
      SEAL.result,
      r.resultEnc,
    );
    if (result.gratuity && result.gratuity.amount > 0n) return true;
  }
  return false;
}

/**
 * The settlements (any stage but cancelled) of the given people with their continuous service, for
 * the one rule on who pays a bonus row (`bonusPayer`, review N5). Read as trusted code.
 */
export async function payerSettlements(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, PayerSettlement[]>> {
  const out = new Map<string, PayerSettlement[]>();
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return out;
  const t = trustedSession(s);
  const rows = await t.tx
    .select({
      id: settlements.id,
      personId: settlements.personId,
      employmentId: settlements.employmentId,
      lastWorkingDay: settlements.lastWorkingDay,
      status: settlements.status,
    })
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, s.actor.orgId),
        inArray(settlements.personId, ids),
        ne(settlements.status, 'cancelled'),
      ),
    );
  for (const r of rows) {
    const service = await serviceOf(
      s,
      { personId: r.personId, employmentId: r.employmentId },
      r.lastWorkingDay,
    );
    const chain = service?.chain.includes(r.employmentId)
      ? service.chain
      : [...(service?.chain ?? []), r.employmentId];
    const list = out.get(r.personId) ?? [];
    list.push({ id: r.id, chain, lastWorkingDay: r.lastWorkingDay, status: r.status });
    out.set(r.personId, list);
  }
  return out;
}

/** The settlement that should claim a person's bonus row, or null when payroll should. */
export async function bonusPayerOf(
  s: ScopedSession,
  rows: readonly { personId: string; employmentId: string | null }[],
): Promise<(string | null)[]> {
  const byPerson = await payerSettlements(
    s,
    rows.map((r) => r.personId),
  );
  return rows.map((r) => bonusPayer(r, byPerson.get(r.personId) ?? []));
}
