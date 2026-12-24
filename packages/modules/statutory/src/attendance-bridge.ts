import {
  loadDirectory,
  registerCycleProvider,
  registerLateLedger,
  registerLeaveDetailProvider,
} from '@solarhr/module-attendance';
import { ValidationError } from '@solarhr/core';
import {
  balancesFor,
  leaveTaken,
  listAdjustments,
  listLeaveTypes,
  requestAdjustment,
} from '@solarhr/module-leave';
import { periodCloseToday, periodOn, trustedSession } from '@solarhr/module-period-close';
import { delegated } from './context';

/*
 * Attendance cannot import the leave or period-close modules (both are built on it), so what it needs
 * from them is plugged in here, through what those modules export: the leave type of each day (for
 * day codes), the attendance cycle and its cut-off, and the ways a late-arrival deduction is taken.
 * The callers have already checked the user's right and scope; reads are made as the system.
 *
 * Loss of pay for a day the person attended has no way in yet, so `recordLossOfPay` is not offered:
 * a deduction that needs it cannot be confirmed until the leave module exports one.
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
    const seat = (await loadDirectory(t, [personId], date, date)).seatOf(personId, date);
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
    async debitLeave(s, input) {
      const t = trustedSession(s);
      const asOf = await periodCloseToday(t);
      const type = (await listLeaveTypes(t, { asOf })).find((x) => x.code === input.leaveTypeCode);
      if (!type) throw new ValidationError('errors.attendance.lateNoLeaveType');
      // The decider is the maker; the leave module's own approval decides the balance change.
      const row = await requestAdjustment(delegated(s, ['leave.adjustment.request']), {
        personId: input.personId,
        leaveTypeId: type.id,
        milliDays: -input.milliDays,
        reason: input.reason.slice(0, 500),
      });
      return { id: row.id };
    },
    async debitStatuses(s, ids) {
      const wanted = new Set(ids);
      return new Map(
        (await listAdjustments(s)).filter((a) => wanted.has(a.id)).map((a) => [a.id, a.status]),
      );
    },
  });
}
