import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { users } from './auth';
import { orgs } from './org';

/*
 * Notifications (CORE-07, WP-02). Events are declared in code by modules; templates and
 * per-user preferences are data. In-app notifications are rows here; email / SMS / WhatsApp go
 * through `notification_deliveries` (an outbox the worker sends through pg-boss) with every
 * attempt logged.
 */

export const notificationChannel = pgEnum('notification_channel', [
  'in_app',
  'email',
  'sms',
  'whatsapp',
]);

/** Org-specific text for one event and channel; overrides the built-in translation keys. */
export const notificationTemplates = pgTable(
  'notification_templates',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    eventKey: text('event_key').notNull(),
    channel: notificationChannel('channel').notNull(),
    locale: text('locale').notNull().default('en'),
    /** Literal text or a translation key; `{{variable}}` placeholders. Null subject: built-in. */
    subject: text('subject'),
    body: text('body').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('notification_templates_uq').on(t.orgId, t.eventKey, t.channel, t.locale),
    orgIsolation(t.orgId),
  ],
);

/** In-app notifications (the bell). */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    eventKey: text('event_key').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** Where the notification points: `{ entityType, entityId }` or a path. */
    link: jsonb('link'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('notifications_user_idx').on(t.orgId, t.userId, t.createdAt),
    index('notifications_unread_idx')
      .on(t.orgId, t.userId)
      .where(sql`${t.readAt} is null`),
    orgIsolation(t.orgId),
  ],
);

/** A user's switch for one event on one channel. No row: the event's default applies. */
export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    eventKey: text('event_key').notNull(),
    channel: notificationChannel('channel').notNull(),
    enabled: boolean('enabled').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('notification_preferences_uq').on(t.orgId, t.userId, t.eventKey, t.channel),
    orgIsolation(t.orgId),
  ],
);

export const notificationDeliveryStatus = pgEnum('notification_delivery_status', [
  'queued',
  'dispatched',
  'sent',
  'failed',
]);

/** Outbox for external channels: one row per recipient and channel. */
export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    eventKey: text('event_key').notNull(),
    channel: notificationChannel('channel').notNull(),
    /** Email address or phone number of the recipient at the time of sending. */
    destination: text('destination').notNull(),
    subject: text('subject'),
    body: text('body').notNull(),
    status: notificationDeliveryStatus('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull(),
    lastError: text('last_error'),
    providerMessageId: text('provider_message_id'),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('notification_deliveries_status_idx').on(t.status, t.createdAt),
    index('notification_deliveries_user_idx').on(t.orgId, t.userId),
    orgIsolation(t.orgId),
  ],
);

/** Delivery log: every send attempt and its outcome. */
export const notificationDeliveryAttempts = pgTable(
  'notification_delivery_attempts',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    deliveryId: uuid('delivery_id')
      .notNull()
      .references(() => notificationDeliveries.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull(),
    outcome: text('outcome', { enum: ['sent', 'error'] }).notNull(),
    error: text('error'),
    providerMessageId: text('provider_message_id'),
    attemptedAt: timestamp('attempted_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('notification_delivery_attempts_idx').on(t.deliveryId, t.attempt),
    orgIsolation(t.orgId),
  ],
);
