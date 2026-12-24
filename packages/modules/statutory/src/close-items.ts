import { openLateDeductions } from '@solarhr/module-attendance';
import { periodCloseNow, registerCloseItemSource } from '@solarhr/module-period-close';

/*
 * Keeps a period from closing while a late-arrival deduction of its days is undecided, or decided
 * with its leave adjustment still waiting. Called from the web and worker start-up (not on import:
 * a script that closes periods without these screens, as the demo story does, is not held by it).
 */
export const LATE_CLOSE_ITEMS = 'late_deductions_open';

export function registerLateCloseItems(): () => void {
  return registerCloseItemSource({
    key: LATE_CLOSE_ITEMS,
    messageKey: 'attendance.lateReview.closeItem',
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
