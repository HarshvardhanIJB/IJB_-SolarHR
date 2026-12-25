import { attendancePermissions, openLateDeductions } from '@solarhr/module-attendance';
import { periodCloseNow, registerCloseItemSource } from '@solarhr/module-period-close';

/*
 * Keeps a period from closing while a late-arrival deduction of its days is undecided, or decided
 * with its leave adjustment still waiting or its loss of pay not yet recorded. Called from the web
 * and worker start-up and by the demo story, not on import. Names and dates are shown to readers who
 * may see late arrivals, for the people they may see them for.
 */
export const LATE_CLOSE_ITEMS = 'late_deductions_open';

export function registerLateCloseItems(): () => void {
  return registerCloseItemSource({
    key: LATE_CLOSE_ITEMS,
    messageKey: 'attendance.lateReview.closeItem',
    namesNeed: attendancePermissions['attendance.late.read'],
    async items(s, query) {
      const open = await openLateDeductions(s, query, { now: periodCloseNow() });
      return open.map((x) => ({
        personId: x.personId,
        date: x.date,
        refId: `${x.personId}:${x.ordinal}`,
      }));
    },
  });
}
