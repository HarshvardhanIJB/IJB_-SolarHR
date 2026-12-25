import {
  addDays,
  loadDirectory,
  registerCycleProvider,
  registerLateLedger,
  registerLeaveDetailProvider,
} from '@solarhr/module-attendance';
import { ValidationError, type ScopedSession } from '@solarhr/core';
import * as leave from '@solarhr/module-leave';
import {
  balancesFor,
  leaveTaken,
  listAdjustments,
  listLeaveTypes,
  requestAdjustment,
  reverseLossOfPay,
} from '@solarhr/module-leave';
import { periodCloseToday, periodOn, trustedSession } from '@solarhr/module-period-close';
import { delegated } from './context';

/** The leave module's way to lose pay for a day attended. Offered once that module exports it. */
type RecordPenalty = (
  s: ScopedSession,
  input: { personId: string; date: string; milliDays: number; reason: string; ref: string },
) => Promise<{ id: string }>;
const recordPenalty = (leave as unknown as { recordPenaltyLossOfPay?: RecordPenalty })
  .recordPenaltyLossOfPay;

/** Raises a balance adjustment: the person confirming is its maker, and the leave module's own approval decides it. */
async function adjust(
  s: ScopedSession,
  input: { personId: string; leaveTypeCode: string; milliDays: number; reason: string },
): Promise<{ id: string }> {
  const t = trustedSession(s);
  const asOf = await periodCloseToday(t);
  const type = (await listLeaveTypes(t, { asOf })).find((x) => x.code === input.leaveTypeCode);
  if (!type) throw new ValidationError('errors.attendance.lateNoLeaveType');
  const row = await requestAdjustment(delegated(s, ['leave.adjustment.request']), {
    personId: input.personId,
    leaveTypeId: type.id,
    milliDays: input.milliDays,
    reason: input.reason.slice(0, 500),
  });
  return { id: row.id };
}

/*
 * Attendance cannot import the leave or period-close modules (both are built on it), so what it needs
 * from them is plugged in here, through what those modules export: the leave type of each day (for
 * day codes), the attendance cycle and its cut-off, and the ways a late-arrival deduction is taken.
 * The callers have already checked the user's right and scope; reads are made as the system.
 *
 * Loss of pay for a day the person attended goes through `recordPenaltyLossOfPay`; until the leave
 * module exports it, a deduction that needs it cannot be confirmed.
 */
export function registerAttendanceBridge(): void {
  registerLeaveDetailProvider(async (s, query) => {
    const taken = await leaveTaken(s, {
      from: query.from,
      to: query.to,
      personIds: query.personIds,
    });
    if (taken.days.length === 0) return [];
    const types = await listLeaveTypes(s, { asOf: query.to, includeInactive: true });
    const category = new Map(types.map((type) => [type.id, type.category]));
    return taken.days.map((d) => ({
      personId: d.personId,
      date: d.date,
      typeCode: d.typeCode,
      category: category.get(d.leaveTypeId) ?? 'custom',
      paid: d.paid,
      milliDays: d.milliDays,
    }));
  });

  registerCycleProvider(async (s, { personId, date }) => {
    const t = trustedSession(s);
    // Someone who joined or left around the date has no job on it: the company's cycle still applies,
    // so the nearest job day within two months says which company's.
    const directory = await loadDirectory(t, [personId], addDays(date, -62), addDays(date, 62));
    let seat = directory.seatOf(personId, date);
    for (let n = 1; !seat && n <= 62; n += 1)
      seat =
        directory.seatOf(personId, addDays(date, n)) ??
        directory.seatOf(personId, addDays(date, -n));
    if (!seat?.legalEntityId) return null;
    const period = await periodOn(t, seat.legalEntityId, date);
    return period
      ? { from: period.fromDate, to: period.toDate, cutOffDate: period.cutOffDate }
      : null;
  });

  registerLateLedger({
    async availableMilli(s, { personId, leaveTypeCode }) {
      const asOf = await periodCloseToday(s);
      const balance = (await balancesFor(s, { personId, asOf })).find(
        (b) => b.code === leaveTypeCode,
      );
      if (!balance) return null;
      // Requests and deductions still waiting for approval are spoken for.
      const waiting = (await listAdjustments(s, { status: ['pending'], personId }))
        .filter((a) => a.leaveTypeId === balance.leaveTypeId && a.milliDays < 0)
        .reduce((sum, a) => sum - a.milliDays, 0);
      return balance.availableMilli - balance.pendingMilli - waiting;
    },
    ...(recordPenalty
      ? {
          async recordLossOfPay(
            s: ScopedSession,
            input: Parameters<RecordPenalty>[1],
          ): Promise<{ id: string }> {
            const row = await recordPenalty(delegated(s, ['leave.lop.manage', 'leave.lop.read']), {
              ...input,
              reason: input.reason.slice(0, 500),
            });
            return { id: row.id };
          },
        }
      : {}),
    debitLeave: (s, input) => adjust(s, { ...input, milliDays: -input.milliDays }),
    creditLeave: (s, input) => adjust(s, input),
    async reverseLossOfPay(s, { id, reason }) {
      const row = await reverseLossOfPay(delegated(s, ['leave.lop.manage', 'leave.lop.read']), {
        entryId: id,
        reason: reason.slice(0, 500),
      });
      return { id: row.id };
    },
    async debitStatuses(s, raised) {
      // Read person by person: the organisation-wide list is only its newest entries.
      const wanted = new Set(raised.map((r) => r.id));
      const out = new Map<string, string>();
      for (const personId of new Set(raised.map((r) => r.personId)))
        for (const a of await listAdjustments(s, { personId }))
          if (wanted.has(a.id)) out.set(a.id, a.status);
      return out;
    },
  });
}
