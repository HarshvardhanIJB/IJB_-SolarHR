import { sql } from 'drizzle-orm';
import { check, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { users } from './auth';
import { notificationChannel, notificationDeliveries } from './notifications';
import { orgs } from './org';

/*
 * Message delivery and calendar feeds (INT-03). No provider setting is stored here: addresses,
 * keys and passwords come from environment variables only.
 */

/** The template registered outside the product (DLT, WhatsApp) for one event on one channel. */
export const notificationChannelTemplates = pgTable(
  'notification_channel_templates',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    eventKey: text('event_key').notNull(),
    channel: notificationChannel('channel').notNull(),
    /** The id the telecom regulator's register or WhatsApp gave the approved wording. */
    templateId: text('template_id').notNull(),
    /** Names of the event's variables, in the order the template's blanks take them. */
    variables: jsonb('variables').$type<string[]>().notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('notification_channel_templates_uq').on(t.orgId, t.eventKey, t.channel),
    check('notification_channel_templates_channel_ck', sql`${t.channel} in ('sms', 'whatsapp')`),
    orgIsolation(t.orgId),
  ],
);

/** What a queued delivery carries beside its text: the template values, or a calendar file. */
export const notificationDeliveryExtras = pgTable(
  'notification_delivery_extras',
  {
    deliveryId: uuid('delivery_id')
      .primaryKey()
      .references(() => notificationDeliveries.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    templateId: text('template_id'),
    templateValues: jsonb('template_values').$type<string[]>(),
    calendarFilename: text('calendar_filename'),
    calendar: text('calendar'),
  },
  (t) => [orgIsolation(t.orgId)],
);

/**
 * A person's calendar subscription. The address holds a random token; only its hash is stored.
 * No row: the feed is off.
 */
export const calendarFeeds = pgTable(
  'calendar_feeds',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    /** When this address was made: a later disabling or recovery of the login kills it. */
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('calendar_feeds_user_uq').on(t.orgId, t.userId),
    unique('calendar_feeds_token_uq').on(t.tokenHash),
    orgIsolation(t.orgId),
  ],
);
