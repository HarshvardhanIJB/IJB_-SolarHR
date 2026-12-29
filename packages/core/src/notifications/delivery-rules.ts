import { and, eq, gt, isNotNull, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  notificationChannelStates,
  notificationDeliveries,
  notificationDeliveryExtras,
  orgs,
  rolePermissions,
  roleAssignments,
  users,
} from '@solarhr/db';
import { businessDate } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import type { ExternalChannel } from './channels';
import { defineNotificationEvent, type NotificationEvent } from './events';
import { notify } from './service';

/*
 * The words and small rules delivery shares with the administrator's screen: how long a message
 * waits, the reasons stored on a delivery, and telling administrators when a channel stops.
 */

/** How long a delivery waits for its channel, and how old one may be and still go. */
export const SETUP_WAIT_DAYS = 3;
export const WAIT_MS = SETUP_WAIT_DAYS * 24 * 60 * 60 * 1000;

/** The test message's own key: not an event. It goes even while its channel is paused. */
export const TEST_EVENT_KEY = 'core.notifications.test';

export const externalChannelLabels: Record<ExternalChannel, string> = {
  email: 'E-mail',
  sms: 'SMS',
  whatsapp: 'WhatsApp',
};

/* Stored reasons. "Not sent" never reached a server; "Not confirmed" may have. */
export const NO_TEMPLATE_REASON = 'No template registered.';
export const EMPTY_VALUE_REASON = 'A value the template needs was empty.';
export const SENSITIVE_VALUE_REASON = 'A value the template needs looked sensitive.';
export const LOST_JOB_REASON = 'Not confirmed as sent: the job sending it stopped.';
export const TOO_OLD_REASON = `Not sent: it waited more than ${SETUP_WAIT_DAYS} days and is too old to send.`;
export const TOO_OLD_UNCONFIRMED_REASON =
  'Not confirmed as sent: it may have gone out, and it is too old to try again.';
export const REQUEUED_TOO_OFTEN_REASON = 'Not sent: the job sending it stopped too many times.';
export const STOPPED_REASON = 'Not sent: stopped by an administrator.';
export const STOPPED_UNCONFIRMED_REASON = 'Not confirmed as sent: stopped by an administrator.';
export const notSetUpReason = (channel: ExternalChannel) =>
  `Not sent: ${externalChannelLabels[channel]} was not set up for ${SETUP_WAIT_DAYS} days.`;
export const pausedReason = (channel: ExternalChannel, why: string) =>
  `Not sent: ${externalChannelLabels[channel]} was paused for ${SETUP_WAIT_DAYS} days. ${why}`;

/** Whether a delivery is still young enough to wait, or to be sent again. */
export const insideWaitWindow = (createdAt: Date, now: Date) =>
  now.getTime() - createdAt.getTime() < WAIT_MS;

/** A pause in force at `at`. */
export const pauseInForce = (at: Date) =>
  and(
    isNotNull(notificationChannelStates.pausedAt),
    or(
      isNull(notificationChannelStates.resumeAfter),
      gt(notificationChannelStates.resumeAfter, at),
    ),
  );

/** Something may already have left for this delivery. */
export const mayHaveGone = sql`exists (
  select 1 from ${notificationDeliveryExtras} x
   where x.delivery_id = ${notificationDeliveries.id}
     and (x.unconfirmed > 0 or x.maybe_sent or x.sending_since is not null))`;

export const channelPausedNotice = defineNotificationEvent({
  key: 'core.notifications.channel_paused',
  variables: ['channel'],
  defaultChannels: ['in_app'],
  mandatory: true,
  english: {
    title: '{{channel}} messages are paused',
    body: 'Open Message delivery under company settings to see why. Messages wait up to three days.',
  },
});

export const messagesExpiringNotice = defineNotificationEvent({
  key: 'core.notifications.messages_expiring',
  variables: ['channel'],
  defaultChannels: ['in_app'],
  mandatory: true,
  english: {
    title: '{{channel}} messages are about to be dropped',
    body: 'They have waited nearly three days while the channel is paused. Open Message delivery under company settings.',
  },
});

/** Everyone who looks after what leaves the system: the logins to tell when it stops. */
export async function deliveryAdministrators(s: ScopedSession): Promise<string[]> {
  const orgId = s.actor.orgId;
  const [org] = await s.tx.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  const today = businessDate(org!.timezone);
  const holders = await s.tx
    .selectDistinct({ id: users.id })
    .from(roleAssignments)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(roleAssignments.scopeType, 'all'),
        eq(users.status, 'active'),
        lte(roleAssignments.effectiveFrom, today),
        or(isNull(roleAssignments.effectiveTo), sql`${roleAssignments.effectiveTo} >= ${today}`),
        sql`${rolePermissions.permission} in ('notifications.template.manage', 'notifications.*', '*')`,
      ),
    );
  return holders.map((h) => h.id);
}

/** Tells everyone who looks after message delivery, on the caller's transaction. */
export async function tellAdministrators(
  s: ScopedSession,
  event: NotificationEvent<'channel'>,
  channel: ExternalChannel,
): Promise<void> {
  await notify(s, {
    event,
    recipients: await deliveryAdministrators(s),
    vars: { channel: externalChannelLabels[channel] },
    link: { path: '/staff/settings/messages' },
  });
}
