import { and, eq, inArray, lte } from '@solarhr/db/orm';
import { leaveLedgerEntries, leaveTypes } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import type { LeaveFigures } from './pure';

/*
 * A month's leave figures by person and type, for the payslip's leave strip and the register's leave
 * columns. This is the one place they come from. The leave module is adding `periodBalances` with
 * these columns: when it lands, the source registered here reads it (with `leave.balance.read`
 * delegated) and passes its rows through `byPerson`. Until then they are read from the ledger in one
 * query for everyone asked. Never from `balancesFor`, which adds every entry whatever date it is
 * given. A type with no entries has no row and prints as nil.
 */

export type LeaveBalanceSource = (
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string },
) => Promise<ReadonlyMap<string, LeaveFigures[]>>;

export interface LedgerFact {
  kind: string;
  sourceType: string;
  milliDays: number;
  effectiveOn: string;
}

/**
 * A period's figures for one leave type: opening + credited - taken - lapsed - encashed + adjusted
 * = closing. The ledger has no encashment entry of its own yet, so that column is nil here.
 */
export function leaveFigures(
  code: string,
  entries: readonly LedgerFact[],
  from: string,
  to: string,
): LeaveFigures {
  const out: LeaveFigures = {
    code,
    opening: 0,
    credited: 0,
    taken: 0,
    lapsed: 0,
    encashed: 0,
    adjusted: 0,
    closing: 0,
  };
  for (const e of entries) {
    if (e.effectiveOn > to) continue;
    out.closing += e.milliDays;
    // An opening balance brought in during the month was there at its start.
    if (e.effectiveOn < from || e.kind === 'opening') out.opening += e.milliDays;
    // Leave cancelled again is given back: it is not leave taken.
    else if (e.kind === 'debit' || e.sourceType === 'request_release') out.taken -= e.milliDays;
    else if (e.kind === 'expiry') out.lapsed -= e.milliDays;
    else if (e.kind === 'adjustment') out.adjusted += e.milliDays;
    else out.credited += e.milliDays;
  }
  return out;
}

/** A row of the leave module's `periodBalances`, as far as a paper uses it. */
export interface PeriodBalanceRow {
  personId: string;
  typeCode: string;
  openingMilli: number;
  creditedMilli: number;
  takenMilli: number;
  lapsedMilli: number;
  encashedMilli: number;
  adjustedMilli: number;
  closingMilli: number;
}

export function byPerson(rows: readonly PeriodBalanceRow[]): Map<string, LeaveFigures[]> {
  const out = new Map<string, LeaveFigures[]>();
  for (const r of rows)
    out.set(r.personId, [
      ...(out.get(r.personId) ?? []),
      {
        code: r.typeCode,
        opening: r.openingMilli,
        credited: r.creditedMilli,
        taken: r.takenMilli,
        lapsed: r.lapsedMilli,
        encashed: r.encashedMilli,
        adjusted: r.adjustedMilli,
        closing: r.closingMilli,
      },
    ]);
  return out;
}

const fromLedger: LeaveBalanceSource = async (s, { personIds, from, to }) => {
  const rows = await s.tx
    .select({
      personId: leaveLedgerEntries.personId,
      code: leaveTypes.code,
      kind: leaveLedgerEntries.kind,
      sourceType: leaveLedgerEntries.sourceType,
      milliDays: leaveLedgerEntries.milliDays,
      effectiveOn: leaveLedgerEntries.effectiveOn,
    })
    .from(leaveLedgerEntries)
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveLedgerEntries.leaveTypeId))
    .where(
      and(
        eq(leaveLedgerEntries.orgId, s.actor.orgId),
        inArray(leaveLedgerEntries.personId, [...personIds]),
        lte(leaveLedgerEntries.effectiveOn, to),
      ),
    );
  const held = new Map<string, Map<string, LedgerFact[]>>();
  for (const row of rows) {
    const types = held.get(row.personId) ?? new Map<string, LedgerFact[]>();
    types.set(row.code, [...(types.get(row.code) ?? []), row]);
    held.set(row.personId, types);
  }
  return new Map(
    [...held].map(([personId, types]) => [
      personId,
      [...types].map(([code, entries]) => leaveFigures(code, entries, from, to)),
    ]),
  );
};

let source: LeaveBalanceSource = fromLedger;

/** Replaces where the figures come from; `null` puts the ledger read back. */
export function registerLeaveBalanceSource(next: LeaveBalanceSource | null): void {
  source = next ?? fromLedger;
}

export async function leaveForPeriod(
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string },
): Promise<ReadonlyMap<string, LeaveFigures[]>> {
  return input.personIds.length ? source(s, input) : new Map();
}
