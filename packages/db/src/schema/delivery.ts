import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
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

/** What a delivery carries beside its text, and the mark of a send in progress. */
export const notificationDeliveryExtras = pgTable(
  'notification_delivery_extras',
  {
    deliveryId: uuid('delivery_id')
      .primaryKey()
      .references(() => notificationDeliveries.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    /** SMS and WhatsApp: the message's variables, to fill the template registered when it goes. */
    templateVars: jsonb('template_vars').$type<Record<string, string>>(),
    calendarFilename: text('calendar_filename'),
    calendar: text('calendar'),
    /** Set while a send is under way. Left set, the message may have gone out unrecorded. */
    sendingSince: timestamp('sending_since', { withTimezone: true }),
    /** Attempts whose result is not known. */
    unconfirmed: integer('unconfirmed').notNull().default(0),
  },
  (t) => [orgIsolation(t.orgId)],
);

/**
 * A channel held back because our setup, not one message, is at fault. Its deliveries wait. Removed
 * when a test message gets through; `resume_after` ends a pause for an outage by itself.
 */
export const notificationChannelPauses = pgTable(
  'notification_channel_pauses',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    channel: notificationChannel('channel').notNull(),
    reason: text('reason').notNull(),
    pausedAt: timestamp('paused_at', { withTimezone: true }).notNull(),
    resumeAfter: timestamp('resume_after', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.channel] }), orgIsolation(t.orgId)],
);

/**
 * A person's calendar subscription. The address holds a random token; only its hash is stored.
 * No row: the feed is off. `ended_at` set: something that ended the person's sessions stopped the
 * address, and the row stays so that they can be told when and by what.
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
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBy: text('ended_by'),
    ...timestamps(),
  },
  (t) => [
    unique('calendar_feeds_user_uq').on(t.orgId, t.userId),
    unique('calendar_feeds_token_uq').on(t.tokenHash),
    orgIsolation(t.orgId),
  ],
);
