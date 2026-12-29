import { z } from 'zod';
import {
  calendarSetup,
  calendarSwitchPermission,
  calendarSyncOverview,
  calendarSyncPermission,
  getEnv,
  myCalendarSync,
  requestCalendarCheck,
  retryCalendarEntries,
  saveCalendarSyncSettings,
  setMyCalendarSync,
} from '@solarhr/core';
import { authedProcedure, permissionProcedure, router } from '../trpc';

const administrator = permissionProcedure(calendarSyncPermission);

/**
 * Writing to Microsoft 365 calendars: a person's own switch, and the administrator's screen. No
 * setting of the Microsoft app is ever read back.
 */
export const calendarSync = router({
  mine: authedProcedure.query(({ ctx }) => ctx.scope((s) => myCalendarSync(s))),
  setMine: authedProcedure
    .input(z.object({ on: z.boolean() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => setMyCalendarSync(s, input.on))),
  overview: administrator.query(({ ctx }) =>
    ctx.scope(async (s) => ({
      setup: calendarSetup(getEnv()),
      ...(await calendarSyncOverview(s)),
    })),
  ),
  /** The company's switches: the narrower permission, as for calendar addresses. */
  save: permissionProcedure(calendarSwitchPermission)
    .input(z.object({ enabled: z.boolean(), holidays: z.boolean() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveCalendarSyncSettings(s, input))),
  /** Checks the caller's own mailbox. It takes no input, so no other can be named. */
  check: administrator.mutation(({ ctx }) =>
    ctx.scope((s) => requestCalendarCheck(s, calendarSetup(getEnv()))),
  ),
  retry: administrator.mutation(({ ctx }) => ctx.scope((s) => retryCalendarEntries(s))),
});
