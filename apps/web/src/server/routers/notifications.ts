import { z } from 'zod';
import {
  getNotificationPreferences,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  notificationChannels,
  setNotificationPreference,
  unreadNotificationCount,
} from '@solarhr/core';
import { authedProcedure, router } from '../trpc';

/** In-app notifications and channel preferences of the signed-in user (CORE-07). */
export const notifications = router({
  list: authedProcedure
    .input(
      z
        .object({
          unreadOnly: z.boolean().optional(),
          limit: z.number().int().min(1).max(100).optional(),
          before: z.coerce.date().optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listNotifications(s, input ?? {}))),
  unreadCount: authedProcedure.query(({ ctx }) => ctx.scope((s) => unreadNotificationCount(s))),
  markRead: authedProcedure
    .input(z.object({ ids: z.array(z.uuid()).min(1).max(200) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => markNotificationsRead(s, input.ids))),
  markAllRead: authedProcedure.mutation(({ ctx }) => ctx.scope((s) => markAllNotificationsRead(s))),
  preferences: router({
    get: authedProcedure.query(({ ctx }) => ctx.scope((s) => getNotificationPreferences(s))),
    set: authedProcedure
      .input(
        z.object({
          eventKey: z.string().min(1).max(120),
          channel: z.enum(notificationChannels),
          enabled: z.boolean(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => setNotificationPreference(s, input))),
  }),
});
