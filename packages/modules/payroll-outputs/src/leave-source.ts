import { and, eq, inArray, lte } from '@solarhr/db/orm';
import { leaveLedgerEntries, leaveTypes } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import type { LeaveFigures } from './pure';

/*
 * A month's leave figures by person and type, for the payslip's leave strip and the register's leave
 * columns. This is the one place they come from: the leave module is adding an export
 * (`periodBalances`) of this shape, and it is registered here when it lands. Until then they are read
 * from the ledger in one query for everyone asked. Never from `balancesFor`, which adds every entry
 * whatever date it is given.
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

/** A period's figures for one leave type. Closing is opening plus added, less taken and lapsed. */
export function leaveFigures(
  code: string,
  entries: readonly LedgerFact[],
  from: string,
  to: string,
): LeaveFigures {
  const out: LeaveFigures = { code, opening: 0, credited: 0, taken: 0, lapsed: 0, closing: 0 };
  for (const e of entries) {
    if (e.effectiveOn > to) continue;
    out.closing += e.milliDays;
    // An opening balance brought in during the month was there at its start.
    if (e.effectiveOn < from || e.kind === 'opening') out.opening += e.milliDays;
    // Leave cancelled again is given back: it is not leave taken.
    else if (e.kind === 'debit' || e.sourceType === 'request_release') out.taken -= e.milliDays;
    else if (e.kind === 'expiry') out.lapsed -= e.milliDays;
    else out.credited += e.milliDays;
  }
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
  const byPerson = new Map<string, Map<string, LedgerFact[]>>();
  for (const row of rows) {
    const types = byPerson.get(row.personId) ?? new Map<string, LedgerFact[]>();
    types.set(row.code, [...(types.get(row.code) ?? []), row]);
    byPerson.set(row.personId, types);
  }
  return new Map(
    [...byPerson].map(([personId, types]) => [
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
