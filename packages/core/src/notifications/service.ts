import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, inArray, isNull, lt, sql } from '@solarhr/db/orm';
import {
  notificationChannelTemplates,
  notificationDeliveries,
  notificationDeliveryExtras,
  notificationPreferences,
  notifications,
  notificationTemplates,
  users,
} from '@solarhr/db';
import { definePermissions } from '../access/permissions';
import { hasPermission } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError, ValidationError } from '../errors';
import {
  effectiveChannels,
  getNotificationEvent,
  listNotificationEvents,
  offeredChannels,
  placeholdersOf,
  type NotificationChannel,
  type NotificationEvent,
} from './events';
import { assertNoSensitiveText, assertSafeVariables } from './guard';
import { DEFAULT_LOCALE, renderTemplate, resolveText } from './messages';

export const notificationPermissions = definePermissions({
  'notifications.template.manage': 'Change notification templates of the organisation',
});

/** Attempts per external delivery (first try plus retries). A delivery mechanic, not a policy. */
export const DELIVERY_MAX_ATTEMPTS = 5;

export type NotificationVars = Record<string, string | number | boolean | null | undefined>;

export type NotificationLink = { entityType: string; entityId: string } | { path: string };

export interface NotifyInput {
  event: NotificationEvent | string;
  /** User ids. Unknown, disabled or other-org users are skipped. */
  recipients: readonly string[];
  vars: NotificationVars;
  link?: NotificationLink;
  /**
   * Where the email goes, by user id, instead of the sign-in address: for someone who has left and
   * can no longer read it. The caller answers for the address being the person's own.
   */
  emailTo?: ReadonlyMap<string, string>;
  /** A calendar file that goes with the e-mail (and only the e-mail). */
  calendar?: { filename: string; content: string };
}

export interface NotifyResult {
  inApp: number;
  queued: number;
}

interface Rendered {
  title: string;
  body: string;
}

/**
 * Sends `event` to `recipients` in the session's transaction: in-app rows are written now; email,
 * SMS and WhatsApp rows go to the delivery outbox, which the worker sends through pg-boss. User
 * preferences apply except on mandatory channels. Sensitive-looking content is refused.
 */
export async function notify(s: ScopedSession, input: NotifyInput): Promise<NotifyResult> {
  const event = typeof input.event === 'string' ? getNotificationEvent(input.event) : input.event;
  for (const name of Object.keys(input.vars)) {
    if (!event.variables.includes(name)) {
      throw new ValidationError('errors.notifications.unknownVariable', `Unknown variable ${name}`);
    }
  }
  assertSafeVariables(input.vars);

  const recipientIds = [...new Set(input.recipients)];
  if (recipientIds.length === 0) return { inApp: 0, queued: 0 };
  const orgId = s.actor.orgId;

  const people = await s.tx
    .select({ id: users.id, email: users.email, phone: users.phoneNumber })
    .from(users)
    .where(
      and(eq(users.orgId, orgId), inArray(users.id, recipientIds), eq(users.status, 'active')),
    );
  if (people.length === 0) return { inApp: 0, queued: 0 };

  const preferenceRows = await s.tx
    .select()
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.orgId, orgId),
        eq(notificationPreferences.eventKey, event.key),
        inArray(
          notificationPreferences.userId,
          people.map((person) => person.id),
        ),
      ),
    );
  const preferences = new Map<string, Map<NotificationChannel, boolean>>();
  for (const row of preferenceRows) {
    const forUser = preferences.get(row.userId) ?? new Map<NotificationChannel, boolean>();
    forUser.set(row.channel, row.enabled);
    preferences.set(row.userId, forUser);
  }

  const templates = await s.tx
    .select()
    .from(notificationTemplates)
    .where(
      and(
        eq(notificationTemplates.orgId, orgId),
        eq(notificationTemplates.eventKey, event.key),
        eq(notificationTemplates.locale, DEFAULT_LOCALE),
        eq(notificationTemplates.active, true),
      ),
    );

  // The templates registered for SMS and WhatsApp. A delivery without one is queued all the same,
  // and the worker marks it "no template registered" where a real gateway needs one.
  const gatewayTemplates = await s.tx
    .select()
    .from(notificationChannelTemplates)
    .where(
      and(
        eq(notificationChannelTemplates.orgId, orgId),
        eq(notificationChannelTemplates.eventKey, event.key),
      ),
    );

  const renderedCache = new Map<NotificationChannel, Rendered>();
  const render = (channel: NotificationChannel): Rendered => {
    const cached = renderedCache.get(channel);
    if (cached) return cached;
    const template = templates.find((row) => row.channel === channel);
    const title = renderTemplate(resolveText(template?.subject ?? event.titleKey), input.vars);
    const body = renderTemplate(resolveText(template?.body ?? event.bodyKey), input.vars);
    assertNoSensitiveText('title', title);
    assertNoSensitiveText('body', body);
    const rendered = { title, body };
    renderedCache.set(channel, rendered);
    return rendered;
  };

  const inAppRows: (typeof notifications.$inferInsert)[] = [];
  const deliveryRows: (typeof notificationDeliveries.$inferInsert)[] = [];
  const extraRows: (typeof notificationDeliveryExtras.$inferInsert)[] = [];
  for (const person of people) {
    for (const channel of effectiveChannels(event, preferences.get(person.id) ?? new Map())) {
      const { title, body } = render(channel);
      if (channel === 'in_app') {
        inAppRows.push({
          orgId,
          userId: person.id,
          eventKey: event.key,
          title,
          body,
          link: input.link ?? null,
        });
        continue;
      }
      const destination =
        channel === 'email' ? (input.emailTo?.get(person.id) ?? person.email) : person.phone;
      if (!destination) continue;
      const deliveryId = randomUUID();
      const gatewayTemplate = gatewayTemplates.find((row) => row.channel === channel);
      if (gatewayTemplate) {
        extraRows.push({
          orgId,
          deliveryId,
          templateId: gatewayTemplate.templateId,
          templateValues: gatewayTemplate.variables.map((name) => String(input.vars[name] ?? '')),
        });
      } else if (channel === 'email' && input.calendar) {
        extraRows.push({
          orgId,
          deliveryId,
          calendarFilename: input.calendar.filename,
          calendar: input.calendar.content,
        });
      }
      deliveryRows.push({
        id: deliveryId,
        orgId,
        userId: person.id,
        eventKey: event.key,
        channel,
        destination,
        subject: channel === 'email' ? title : null,
        body: channel === 'email' ? body : `${title}: ${body}`,
        maxAttempts: DELIVERY_MAX_ATTEMPTS,
      });
    }
  }
  if (inAppRows.length > 0) await s.tx.insert(notifications).values(inAppRows);
  if (deliveryRows.length > 0) await s.tx.insert(notificationDeliveries).values(deliveryRows);
  if (extraRows.length > 0) await s.tx.insert(notificationDeliveryExtras).values(extraRows);
  return { inApp: inAppRows.length, queued: deliveryRows.length };
}

/** Attaches a calendar file to an e-mail a module put in the outbox itself. */
export async function addDeliveryCalendar(
  s: ScopedSession,
  deliveryId: string,
  calendar: { filename: string; content: string },
): Promise<void> {
  await s.tx.insert(notificationDeliveryExtras).values({
    orgId: s.actor.orgId,
    deliveryId,
    calendarFilename: calendar.filename,
    calendar: calendar.content,
  });
}

function requireUser(s: ScopedSession): string {
  if (!s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

const mine = (s: ScopedSession, userId: string) =>
  and(eq(notifications.orgId, s.actor.orgId), eq(notifications.userId, userId));

/** The actor's in-app notifications, newest first. `before` pages by creation time. */
export async function listNotifications(
  s: ScopedSession,
  options: {
    unreadOnly?: boolean | undefined;
    limit?: number | undefined;
    before?: Date | undefined;
  } = {},
) {
  const userId = requireUser(s);
  return s.tx
    .select()
    .from(notifications)
    .where(
      and(
        mine(s, userId),
        options.unreadOnly ? isNull(notifications.readAt) : undefined,
        options.before ? lt(notifications.createdAt, options.before) : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(options.limit ?? 50);
}

export async function unreadNotificationCount(s: ScopedSession): Promise<number> {
  const userId = requireUser(s);
  const [row] = await s.tx
    .select({ value: count() })
    .from(notifications)
    .where(and(mine(s, userId), isNull(notifications.readAt)));
  return row?.value ?? 0;
}

/** Marks the actor's own notifications read; ids of other users are ignored. Returns how many. */
export async function markNotificationsRead(
  s: ScopedSession,
  ids: readonly string[],
): Promise<number> {
  const userId = requireUser(s);
  if (ids.length === 0) return 0;
  const rows = await s.tx
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(and(mine(s, userId), inArray(notifications.id, [...ids]), isNull(notifications.readAt)))
    .returning({ id: notifications.id });
  return rows.length;
}

export async function markAllNotificationsRead(s: ScopedSession): Promise<number> {
  const userId = requireUser(s);
  const rows = await s.tx
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(and(mine(s, userId), isNull(notifications.readAt)))
    .returning({ id: notifications.id });
  return rows.length;
}

export interface PreferenceView {
  eventKey: string;
  channel: NotificationChannel;
  enabled: boolean;
  mandatory: boolean;
}

/** Every declared event and channel the actor can receive, with their current switch. */
export async function getNotificationPreferences(s: ScopedSession): Promise<PreferenceView[]> {
  const userId = requireUser(s);
  const rows = await s.tx
    .select()
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.orgId, s.actor.orgId),
        eq(notificationPreferences.userId, userId),
      ),
    );
  const result: PreferenceView[] = [];
  for (const event of listNotificationEvents()) {
    const stored = new Map(
      rows.filter((row) => row.eventKey === event.key).map((row) => [row.channel, row.enabled]),
    );
    const active = new Set(effectiveChannels(event, stored));
    for (const channel of offeredChannels(event)) {
      result.push({
        eventKey: event.key,
        channel,
        enabled: active.has(channel),
        mandatory: event.mandatoryChannels.includes(channel),
      });
    }
  }
  return result;
}

/** Switches one channel of one event for the actor. Mandatory channels cannot be switched off. */
export async function setNotificationPreference(
  s: ScopedSession,
  input: { eventKey: string; channel: NotificationChannel; enabled: boolean },
): Promise<void> {
  const userId = requireUser(s);
  const event = getNotificationEvent(input.eventKey);
  if (!offeredChannels(event).includes(input.channel)) {
    throw new ValidationError('errors.notifications.channelNotOffered');
  }
  if (event.mandatoryChannels.includes(input.channel) && !input.enabled) {
    throw new ValidationError('errors.notifications.mandatory');
  }
  await s.tx
    .insert(notificationPreferences)
    .values({
      orgId: s.actor.orgId,
      userId,
      eventKey: event.key,
      channel: input.channel,
      enabled: input.enabled,
    })
    .onConflictDoUpdate({
      target: [
        notificationPreferences.orgId,
        notificationPreferences.userId,
        notificationPreferences.eventKey,
        notificationPreferences.channel,
      ],
      set: { enabled: input.enabled, updatedAt: sql`now()` },
    });
  await s.audit({
    action: 'notifications.preference.set',
    entityType: 'core.user',
    entityId: userId,
    metadata: { eventKey: event.key, channel: input.channel, enabled: input.enabled },
  });
}

/**
 * Creates or replaces the org's template for one event and channel. Placeholders must be declared
 * variables of the event, and literal text is checked by the sensitive-value guard.
 */
export async function upsertNotificationTemplate(
  s: ScopedSession,
  input: {
    eventKey: string;
    channel: NotificationChannel;
    subject?: string | null;
    body: string;
    active?: boolean;
  },
) {
  if (!hasPermission(s.actor, notificationPermissions['notifications.template.manage'])) {
    throw new AccessDeniedError();
  }
  const event = getNotificationEvent(input.eventKey);
  if (!offeredChannels(event).includes(input.channel)) {
    throw new ValidationError('errors.notifications.channelNotOffered');
  }
  for (const text of [input.subject ?? '', input.body]) {
    for (const name of placeholdersOf(text)) {
      if (!event.variables.includes(name)) {
        throw new ValidationError('errors.notifications.unknownVariable');
      }
    }
    assertNoSensitiveText('template', text);
  }
  const values = {
    orgId: s.actor.orgId,
    eventKey: event.key,
    channel: input.channel,
    locale: DEFAULT_LOCALE,
    subject: input.subject ?? null,
    body: input.body,
    active: input.active ?? true,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
  };
  const [row] = await s.tx
    .insert(notificationTemplates)
    .values(values)
    .onConflictDoUpdate({
      target: [
        notificationTemplates.orgId,
        notificationTemplates.eventKey,
        notificationTemplates.channel,
        notificationTemplates.locale,
      ],
      set: {
        subject: values.subject,
        body: values.body,
        active: values.active,
        updatedBy: values.updatedBy,
        updatedAt: sql`now()`,
      },
    })
    .returning();
  await s.audit({
    action: 'notifications.template.upsert',
    entityType: 'notifications.template',
    entityId: row!.id,
    after: row as Record<string, unknown>,
  });
  return row!;
}
