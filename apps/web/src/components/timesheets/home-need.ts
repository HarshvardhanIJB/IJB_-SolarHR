'use client';

import { groupNeeds } from '@solarhr/module-home/pure';
import { trpc } from '../../trpc/client';
import type { HomeData } from '../home/hooks';

/*
 * The home's "submit your timesheet" row. It comes from a request of its own, made only for a person
 * the navigation shows the timesheet to, and is merged into the rows the home already has.
 */
export function useNeedsWithTimesheet() {
  const nav = trpc.home.nav.useQuery(undefined, { staleTime: 30_000, retry: false });
  const due = trpc.timesheets.mine.home.useQuery(undefined, {
    enabled: nav.data?.entries.includes('my-timesheet') === true,
    retry: false,
  });
  const week = due.data?.dueWeek;
  return (needs: HomeData['needs']): HomeData['needs'] =>
    week
      ? // The home's rows as they arrived over the wire; grouping only reorders and counts them.
        (groupNeeds([
          ...needs.now,
          ...needs.today,
          {
            id: `timesheet_due:${week}`,
            kind: 'timesheet_due',
            count: 1,
            href: '/staff/timesheets',
            params: { week },
          },
        ]) as HomeData['needs'])
      : needs;
}
