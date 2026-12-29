import { z } from 'zod';
import {
  CALENDAR_ADDRESSES_PERMISSION,
  calendarAddressesOffered,
  channelSetup,
  externalChannels,
  failedDeliveries,
  getEnv,
  getNotificationPreferences,
  listChannelTemplates,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  messageDeliveryOverview,
  notificationChannels,
  notificationPermissions,
  removeChannelTemplate,
  resendDelivery,
  saveChannelTemplate,
  sendTestMessage,
  setCalendarAddressesOffered,
  stopDelivery,
  setNotificationPreference,
  SETUP_WAIT_DAYS,
  templatableEvents,
  unreadNotificationCount,
} from '@solarhr/core';
import { authedProcedure, permissionProcedure, router } from '../trpc';

const administrator = permissionProcedure(notificationPermissions['notifications.template.manage']);

const templateKey = z.object({
  eventKey: z.string().min(1).max(120),
  channel: z.enum(['sms', 'whatsapp']),
});

/** Message delivery, for an administrator. No provider setting is read back or written. */
const delivery = router({
  overview: administrator.query(({ ctx }) =>
    ctx.scope(async (s) => ({
      setup: channelSetup(getEnv()),
      waitDays: SETUP_WAIT_DAYS,
      channels: await messageDeliveryOverview(s),
      templates: await listChannelTemplates(s),
      events: templatableEvents(),
      calendarAddressesOffered: await calendarAddressesOffered(s),
    })),
  ),
  /** Whether calendar addresses exist at all: its own, narrower permission. */
  setCalendarAddresses: permissionProcedure(CALENDAR_ADDRESSES_PERMISSION)
    .input(z.object({ offered: z.boolean() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => setCalendarAddressesOffered(s, input.offered))),
  failed: administrator
    .input(z.object({ channel: z.enum(externalChannels), reason: z.string().max(400) }))
    .query(({ ctx, input }) => ctx.scope((s) => failedDeliveries(s, input))),
  resend: administrator
    .input(z.object({ id: z.uuid(), mayHaveArrived: z.boolean().optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        resendDelivery(s, input.id, { mayHaveArrived: input.mayHaveArrived ?? false }),
      ),
    ),
  stop: administrator
    .input(z.object({ id: z.uuid() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => stopDelivery(s, input.id))),
  saveTemplate: administrator
    .input(
      templateKey.extend({
        templateId: z.string().trim().min(1).max(100),
        variables: z.array(z.string().min(1).max(60)).max(20),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveChannelTemplate(s, input))),
  removeTemplate: administrator
    .input(templateKey)
    .mutation(({ ctx, input }) => ctx.scope((s) => removeChannelTemplate(s, input))),
  sendTest: administrator
    .input(z.object({ channel: z.enum(externalChannels) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        sendTestMessage(s, {
          channel: input.channel,
          setup: channelSetup(getEnv())[input.channel],
        }),
      ),
    ),
});

/** In-app notifications and channel preferences of the signed-in user (CORE-07). */
export const notifications = router({
  delivery,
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
