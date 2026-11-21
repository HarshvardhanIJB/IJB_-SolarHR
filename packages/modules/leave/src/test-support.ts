import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDailyRecords,
  leaveLedgerEntries,
  leaveTypes,
} from '@solarhr/db';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { setLeaveClockOverride } from './clock';
import { sumBalance } from './pure';

/** Helpers shared by the database tests of this package (never imported by product code). */
export const TZ = 'Asia/Kolkata';
export const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, TZ));

export function helpers(t: SeededTestDatabase) {
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const typeId = async (code: string) => {
    const [row] = await t.client.db
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(and(eq(leaveTypes.orgId, t.orgId), eq(leaveTypes.code, code)));
    return row!.id;
  };
  const approvalOf = async (entityId: string) => {
    const [row] = await t.client.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entityId));
    return row!;
  };
  const approve = async (actor: Actor, entityId: string, now: Date) => {
    const approval = await approvalOf(entityId);
    return as(actor, (s) => approveRequest(s, approval.id, { comment: null }, { now }));
  };
  const balanceOf = async (personId: string, code: string) => {
    const id = await typeId(code);
    const rows = await t.client.db
      .select()
      .from(leaveLedgerEntries)
      .where(
        and(eq(leaveLedgerEntries.personId, personId), eq(leaveLedgerEntries.leaveTypeId, id)),
      );
    return sumBalance(
      rows.map((r) => ({
        id: r.id,
        kind: r.kind as 'credit',
        milliDays: r.milliDays,
        effectiveOn: r.effectiveOn,
        expiresOn: r.expiresOn,
        sourceId: r.sourceId,
      })),
    );
  };
  const recordOf = async (personId: string, date: string) => {
    const [row] = await t.client.db
      .select()
      .from(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.personId, personId),
          eq(attendanceDailyRecords.workDate, date),
        ),
      );
    return row;
  };
  return { as, typeId, approvalOf, approve, balanceOf, recordOf };
}

/** Fixes the clock of both modules (attendance computes with its own). Pass null to restore the real clock. */
export function pin(fn: (() => Date) | null): void {
  setClockOverride(fn);
  setLeaveClockOverride(fn);
}
