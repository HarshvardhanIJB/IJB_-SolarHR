import { sql } from 'drizzle-orm';
import {
  boolean,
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
    /** A server answered an attempt in a way that may mean it took the message (500, 502). */
    maybeSent: boolean('maybe_sent').notNull().default(false),
    /** When this delivery was part of a channel's pause. */
    heldAt: timestamp('held_at', { withTimezone: true }),
    /** Times it was queued again after its job was lost. */
    requeues: integer('requeues').notNull().default(0),
  },
  (t) => [orgIsolation(t.orgId)],
);

/**
 * What is known about a channel: whether it is paused, the last delivery that failed in a way that
 * looks like our setup (the first of the two it takes to pause), and when it last worked.
 */
export const notificationChannelStates = pgTable(
  'notification_channel_states',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    channel: notificationChannel('channel').notNull(),
    /** Set while the channel is paused; `resume_after` ends a pause for an outage by itself. */
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    reason: text('reason'),
    resumeAfter: timestamp('resume_after', { withTimezone: true }),
    suspectDeliveryId: uuid('suspect_delivery_id'),
    lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
    testConfirmedAt: timestamp('test_confirmed_at', { withTimezone: true }),
    /** When administrators were told that waiting messages are about to be dropped. */
    warnedAt: timestamp('warned_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.channel] }), orgIsolation(t.orgId)],
);

/**
 * Whether the company offers calendar addresses at all. No row: it does not. An address opens
 * without sign-in, so this is off until an administrator turns it on.
 */
export const calendarFeedSettings = pgTable(
  'calendar_feed_settings',
  {
    orgId: uuid('org_id')
      .primaryKey()
      .references(() => orgs.id),
    offered: boolean('offered').notNull().default(false),
    changedBy: uuid('changed_by').notNull(),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [orgIsolation(t.orgId)],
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
    /** The same moment by the database's clock, to set beside the audit log's own times. */
    issuedDbAt: timestamp('issued_db_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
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
