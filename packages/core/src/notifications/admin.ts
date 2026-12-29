import { and, count, desc, eq, inArray, notLike, sql } from '@solarhr/db/orm';
import {
  notificationChannelTemplates,
  notificationDeliveries,
  notificationDeliveryExtras,
  users,
} from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { requireOrgWide, withOwnerRights } from '../auth/admin/shared';
import { consumeRateLimit } from '../auth/rate-limit';
import { ConflictError, ValidationError } from '../errors';
import type { ExternalChannel } from './channels';
import { externalChannels, type ChannelSetup } from './config';
import { EMPTY_VALUE_REASON, NO_TEMPLATE_REASON, notSetUpReason } from './delivery';
import { listNotificationEvents, offeredChannels } from './events';
import { resolveText } from './messages';
import { DELIVERY_MAX_ATTEMPTS, notificationPermissions } from './service';

/*
 * What an administrator sees and sets about message delivery: each channel's recent results, the
 * template registered for each event on SMS and WhatsApp, and a test message to themselves.
 * Needs `notifications.template.manage` organisation-wide. No setting of a provider is read or
 * written here, and addresses and numbers are shown only in part. What a message was about is not
 * shown, and messages of a confidential matter are left out altogether: that somebody was written to
 * about one says they are a party to it.
 */

/** Events of confidential matters (`helpdesk.confidential.update`). */
const CONFIDENTIAL_EVENTS = '%.confidential.%';

/** The test message's own key: not an event, so nobody's preferences list it. */
export const TEST_EVENT_KEY = 'core.notifications.test';
const TEST_SUBJECT = 'SolarHR test message';
const TEST_BODY = 'This is a test message from SolarHR. Nothing needs doing.';
const TESTS_PER_HOUR = 5;

export type GatewayChannel = 'sms' | 'whatsapp';

const manage = (s: ScopedSession) =>
  requireOrgWide(s.actor, notificationPermissions['notifications.template.manage']);

export interface TemplatableEvent {
  key: string;
  /** The built-in title, placeholders and all. */
  title: string;
  channels: GatewayChannel[];
  variables: string[];
}

/** Every event that may go by SMS or WhatsApp, and the test message. */
export function templatableEvents(): TemplatableEvent[] {
  const events = listNotificationEvents().flatMap((event) => {
    const channels = offeredChannels(event).filter(
      (channel): channel is GatewayChannel => channel === 'sms' || channel === 'whatsapp',
    );
    return channels.length
      ? [
          {
            key: event.key,
            title: resolveText(event.titleKey),
            channels,
            variables: [...event.variables] as string[],
          },
        ]
      : [];
  });
  return [
    { key: TEST_EVENT_KEY, title: TEST_SUBJECT, channels: ['sms', 'whatsapp'], variables: [] },
    ...events.sort((a, b) => a.key.localeCompare(b.key)),
  ];
}

export async function listChannelTemplates(s: ScopedSession) {
  manage(s);
  return s.tx
    .select({
      eventKey: notificationChannelTemplates.eventKey,
      channel: notificationChannelTemplates.channel,
      templateId: notificationChannelTemplates.templateId,
      variables: notificationChannelTemplates.variables,
    })
    .from(notificationChannelTemplates)
    .where(eq(notificationChannelTemplates.orgId, s.actor.orgId));
}

const templateOf = (s: ScopedSession, eventKey: string, channel: GatewayChannel) =>
  and(
    eq(notificationChannelTemplates.orgId, s.actor.orgId),
    eq(notificationChannelTemplates.eventKey, eventKey),
    eq(notificationChannelTemplates.channel, channel),
  );

export async function saveChannelTemplate(
  s: ScopedSession,
  input: { eventKey: string; channel: GatewayChannel; templateId: string; variables: string[] },
): Promise<void> {
  manage(s);
  const event = templatableEvents().find((e) => e.key === input.eventKey);
  if (!event?.channels.includes(input.channel)) {
    throw new ValidationError('errors.notifications.channelNotOffered');
  }
  const templateId = input.templateId.trim();
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(templateId)) {
    throw new ValidationError('errors.notifications.templateId');
  }
  if (input.variables.length > 20 || input.variables.some((v) => !event.variables.includes(v))) {
    throw new ValidationError('errors.notifications.unknownVariable');
  }
  const [before] = await s.tx
    .select()
    .from(notificationChannelTemplates)
    .where(templateOf(s, event.key, input.channel));
  const [row] = await s.tx
    .insert(notificationChannelTemplates)
    .values({
      orgId: s.actor.orgId,
      eventKey: event.key,
      channel: input.channel,
      templateId,
      variables: input.variables,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoUpdate({
      target: [
        notificationChannelTemplates.orgId,
        notificationChannelTemplates.eventKey,
        notificationChannelTemplates.channel,
      ],
      set: {
        templateId,
        variables: input.variables,
        updatedBy: s.actor.userId,
        updatedAt: sql`now()`,
      },
    })
    .returning();
  await s.audit({
    action: 'notifications.channel_template.save',
    entityType: 'notifications.channel_template',
    entityId: row!.id,
    ...(before ? { before: { templateId: before.templateId, variables: before.variables } } : {}),
    after: { eventKey: event.key, channel: input.channel, templateId, variables: input.variables },
  });
}

export async function removeChannelTemplate(
  s: ScopedSession,
  input: { eventKey: string; channel: GatewayChannel },
): Promise<void> {
  manage(s);
  const [row] = await s.tx
    .delete(notificationChannelTemplates)
    .where(templateOf(s, input.eventKey, input.channel))
    .returning();
  if (!row) return;
  await s.audit({
    action: 'notifications.channel_template.remove',
    entityType: 'notifications.channel_template',
    entityId: row.id,
    before: { eventKey: row.eventKey, channel: row.channel, templateId: row.templateId },
  });
}

/** Enough of an address or number to recognise it, never all of it. */
export function maskDestination(destination: string): string {
  const at = destination.lastIndexOf('@');
  if (at > 0) return `${destination.slice(0, 1)}•••${destination.slice(at)}`;
  return `••••••${destination.slice(-4)}`;
}

export interface DeliveryLine {
  id: string;
  at: Date;
  person: string;
  to: string;
  /** Sent; not sent because something is missing; or refused. */
  result: 'sent' | 'not_sent' | 'failed';
  reason: string | null;
}

/** A message still waiting after this long on a channel that is set up points at the worker. */
const STALLED_MINUTES = 10;

export interface ChannelOverview {
  channel: ExternalChannel;
  waiting: number;
  /** Of those waiting, the ones queued more than ten minutes ago. */
  stalled: number;
  sent: DeliveryLine[];
  notSent: DeliveryLine[];
}

export async function messageDeliveryOverview(s: ScopedSession): Promise<ChannelOverview[]> {
  manage(s);
  const orgId = s.actor.orgId;
  const latest = async (channel: ExternalChannel, status: 'sent' | 'failed', limit: number) => {
    const rows = await s.tx
      .select({ d: notificationDeliveries, person: users.name })
      .from(notificationDeliveries)
      .innerJoin(users, eq(users.id, notificationDeliveries.userId))
      .where(
        and(
          eq(notificationDeliveries.orgId, orgId),
          eq(notificationDeliveries.channel, channel),
          eq(notificationDeliveries.status, status),
          notLike(notificationDeliveries.eventKey, CONFIDENTIAL_EVENTS),
        ),
      )
      .orderBy(desc(notificationDeliveries.updatedAt))
      .limit(limit);
    return rows.map(({ d, person }): DeliveryLine => {
      const missing = [NO_TEMPLATE_REASON, EMPTY_VALUE_REASON, notSetUpReason(channel)].includes(
        d.lastError ?? '',
      );
      return {
        id: d.id,
        at: d.updatedAt,
        person,
        to: maskDestination(d.destination),
        result: status === 'sent' ? 'sent' : missing ? 'not_sent' : 'failed',
        reason: status === 'sent' ? null : d.lastError,
      };
    });
  };
  const result: ChannelOverview[] = [];
  for (const channel of externalChannels) {
    const [waiting] = await s.tx
      .select({
        value: count(),
        stalled:
          sql<number>`count(*) filter (where ${notificationDeliveries.createdAt} < now() - make_interval(mins => ${STALLED_MINUTES}))`.mapWith(
            Number,
          ),
      })
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.orgId, orgId),
          eq(notificationDeliveries.channel, channel),
          inArray(notificationDeliveries.status, ['queued', 'dispatched']),
        ),
      );
    result.push({
      channel,
      waiting: waiting?.value ?? 0,
      stalled: waiting?.stalled ?? 0,
      sent: await latest(channel, 'sent', 5),
      notSent: await latest(channel, 'failed', 10),
    });
  }
  return result;
}

/**
 * Queues one test message to the signed-in person's own sign-in address or phone number, through
 * the same outbox as everything else. Refused where nothing would be sent.
 */
export async function sendTestMessage(
  s: ScopedSession,
  input: { channel: ExternalChannel; setup: ChannelSetup },
): Promise<void> {
  manage(s);
  const userId = s.actor.userId!;
  const orgId = s.actor.orgId;
  if (input.setup !== 'ready') {
    throw new ConflictError(
      input.setup === 'demo' ? 'errors.notifications.demo' : 'errors.notifications.notSetUp',
    );
  }
  const [me] = await s.tx
    .select({ email: users.email, phone: users.phoneNumber })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.id, userId)));
  const to = input.channel === 'email' ? me?.email : me?.phone;
  if (!to) throw new ConflictError('errors.notifications.noOwnAddress');
  const [template] =
    input.channel === 'email'
      ? []
      : await s.tx
          .select()
          .from(notificationChannelTemplates)
          .where(templateOf(s, TEST_EVENT_KEY, input.channel));
  if (input.channel !== 'email' && !template) {
    throw new ConflictError('errors.notifications.noTemplate');
  }
  // The counter table is closed to the application's database role.
  const limit = await withOwnerRights(s.tx, () =>
    consumeRateLimit(s.tx, orgId, `test-message:${userId}`, {
      window: 3600,
      max: TESTS_PER_HOUR,
    }),
  );
  if (!limit.allowed) throw new ConflictError('errors.notifications.testLimit');
  const [delivery] = await s.tx
    .insert(notificationDeliveries)
    .values({
      orgId,
      userId,
      eventKey: TEST_EVENT_KEY,
      channel: input.channel,
      destination: to,
      subject: input.channel === 'email' ? TEST_SUBJECT : null,
      body: TEST_BODY,
      maxAttempts: DELIVERY_MAX_ATTEMPTS,
    })
    .returning({ id: notificationDeliveries.id });
  if (template) {
    await s.tx.insert(notificationDeliveryExtras).values({
      orgId,
      deliveryId: delivery!.id,
      templateId: template.templateId,
      templateValues: [],
    });
  }
  await s.audit({
    action: 'notifications.test.send',
    entityType: 'notifications.delivery',
    entityId: delivery!.id,
    metadata: { channel: input.channel },
  });
}
