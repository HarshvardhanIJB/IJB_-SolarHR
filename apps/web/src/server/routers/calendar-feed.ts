import { calendarFeedStatus, getEnv, issueCalendarFeed, turnOffCalendarFeed } from '@solarhr/core';
import { authedProcedure, router } from '../trpc';

const address = (token: string) =>
  new URL(`/api/calendar-feed/${token}/calendar.ics`, getEnv().APP_URL).toString();

/** The signed-in person's own calendar subscription. The address is shown once, when it is made. */
export const calendarFeed = router({
  status: authedProcedure.query(({ ctx }) => ctx.scope((s) => calendarFeedStatus(s))),
  /** Turns the feed on, or replaces its address: the old one stops at once. */
  newAddress: authedProcedure.mutation(({ ctx }) =>
    ctx.scope(async (s) => ({ url: address((await issueCalendarFeed(s)).token) })),
  ),
  turnOff: authedProcedure.mutation(({ ctx }) => ctx.scope((s) => turnOffCalendarFeed(s))),
});
