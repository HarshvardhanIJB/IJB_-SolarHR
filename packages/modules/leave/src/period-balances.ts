import { and, eq, inArray, lte } from '@solarhr/db/orm';
import { leaveLedgerEntries, leaveRequests, leaveTypes } from '@solarhr/db';
import {
  AccessDeniedError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { requestsAsRecorded } from './as-recorded';
import { leavePermissions as p } from './permissions';
import { trustedSession, visiblePeopleIds } from './person';
import {
  bridgeStands,
  isDate,
  periodStatement,
  type Statement,
  type StatementColumn,
  type StatementEntry,
} from './pure';

/*
 * Balances of many people over a period, for the muster, the payslip, the salary register and the
 * statutory leave register. Read from the ledger; approved leave is placed on the days it was taken,
 * so a request that crosses the end of a period is split between the two.
 */

export interface PeriodBalance extends Statement {
  personId: string;
  leaveTypeId: string;
  typeCode: string;
  typeName: string;
}

type Ledger = typeof leaveLedgerEntries.$inferSelect;
type Request = typeof leaveRequests.$inferSelect;

function columnOf(row: Ledger): StatementColumn {
  if (row.kind === 'credit') return 'credited';
  if (row.kind === 'expiry') return 'lapsed';
  if (row.kind === 'opening') return 'opening';
  if (row.kind === 'debit') return row.sourceType === 'encashment' ? 'encashed' : 'taken';
  return 'adjusted';
}

/** The days an approved request still takes, on their own dates. */
function takenDays(request: Request, byId: ReadonlyMap<string, Request>): StatementEntry[] {
  if (request.status === 'cancelled') return [];
  const end = request.effectiveTo ?? request.toDate;
  return request.breakdown
    .filter(
      (d) =>
        d.milliDays > 0 &&
        (d.bridge
          ? bridgeStands(d.date, byId.get(d.bridge)) &&
            (request.effectiveTo === null || d.date <= end)
          : d.date <= end),
    )
    .map((d) => ({ date: d.date, milli: -d.milliDays, column: 'taken' as const }));
}

/**
 * One row per person and leave type that has any entry up to `to`, for those of `personIds` the
 * caller may see. Needs `leave.balance.read`. Three reads whatever the number of people. With
 * `recordedUpTo`, the answer is the one the records gave at that moment.
 */
export async function periodBalances(
  s: ScopedSession,
  input: {
    personIds: readonly string[];
    from: string;
    to: string;
    recordedUpTo?: Date | undefined;
  },
): Promise<PeriodBalance[]> {
  if (!isDate(input.from) || !isDate(input.to) || input.to < input.from) {
    throw new ValidationError('errors.leave.badRange');
  }
  if (!hasPermission(s.actor, p['leave.balance.read'])) throw new AccessDeniedError();
  // The person is checked against the reader's scope, not each entry: whoever may see them sees
  // entries stamped with the units they belonged to before.
  const seen = await visiblePeopleIds(s, input.personIds, p['leave.balance.read']);
  if (seen.length === 0) return [];
  const t = trustedSession(s);
  const rows = await t.tx
    .select()
    .from(leaveLedgerEntries)
    .where(
      and(
        eq(leaveLedgerEntries.orgId, s.actor.orgId),
        inArray(leaveLedgerEntries.personId, seen),
        input.recordedUpTo ? lte(leaveLedgerEntries.createdAt, input.recordedUpTo) : undefined,
      ),
    );
  if (rows.length === 0) return [];
  const types = await t.tx.select().from(leaveTypes).where(eq(leaveTypes.orgId, s.actor.orgId));
  // Every request of the people seen: the debited ones give their days, the others say which
  // neighbours still stand.
  const requests = await t.tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, s.actor.orgId),
        inArray(leaveRequests.personId, [...new Set(rows.map((r) => r.personId))]),
      ),
    );
  const then = input.recordedUpTo
    ? await requestsAsRecorded(t, requests, input.recordedUpTo)
    : requests;
  const byId = new Map(then.map((r) => [r.id, r]));
  const groups = new Map<string, StatementEntry[]>();
  for (const row of rows) {
    const key = `${row.personId}|${row.leaveTypeId}`;
    const entries = groups.get(key) ?? [];
    groups.set(key, entries);
    const request = row.sourceId ? byId.get(row.sourceId) : undefined;
    // What a cancellation gave back is already left out of the request's own days.
    if (row.sourceType === 'request_release' && request) continue;
    if (row.kind === 'debit' && row.sourceType === 'request' && request) {
      entries.push(...takenDays(request, byId));
      continue;
    }
    entries.push({ date: row.effectiveOn, milli: row.milliDays, column: columnOf(row) });
  }
  const typeOf = new Map(types.map((x) => [x.id, x]));
  const out: PeriodBalance[] = [];
  for (const [key, entries] of groups) {
    const [personId, leaveTypeId] = key.split('|') as [string, string];
    const type = typeOf.get(leaveTypeId);
    if (!type || !entries.some((e) => e.date <= input.to)) continue;
    out.push({
      personId,
      leaveTypeId,
      typeCode: type.code,
      typeName: type.name,
      ...periodStatement(entries, input.from, input.to),
    });
  }
  return out.sort(
    (a, b) => a.personId.localeCompare(b.personId) || a.typeCode.localeCompare(b.typeCode),
  );
}
