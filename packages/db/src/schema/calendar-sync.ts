import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, orgIsolation, timestamps } from './_shared';
import { users } from './auth';
import { orgs } from './org';

/*
 * Writing people's own calendar items into their Microsoft 365 calendar. The keys of the Microsoft
 * app come from environment variables only: nothing of them is stored here.
 */

const at = (name: string) => timestamp(name, { withTimezone: true });
const org = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);

/** What is sent to Microsoft for one entry: a title, times and how the time shows. Nothing else. */
export interface CalendarEventPayload {
  title: string;
  allDay: boolean;
  /** Wall-clock times in `timeZone`, without an offset. An all-day entry ends the day after. */
  start: string;
  end: string;
  timeZone: string;
  showAs: 'oof' | 'busy' | 'free';
}

/** The company's switches, and what is known about the connection. No row: off. */
export const calendarSyncSettings = pgTable(
  'calendar_sync_settings',
  {
    orgId: org(),
    enabled: boolean('enabled').notNull().default(false),
    holidays: boolean('holidays').notNull().default(false),
    /** Set while writing is paused; `resume_after` ends a pause for an outage by itself. */
    pausedAt: at('paused_at'),
    reason: text('reason'),
    resumeAfter: at('resume_after'),
    /** The first of the two people it takes to pause. */
    suspectUserId: uuid('suspect_user_id'),
    /** When Microsoft last accepted anything, a check included. */
    lastSuccessAt: at('last_success_at'),
    checkRequestedAt: at('check_requested_at'),
    checkRequestedBy: uuid('check_requested_by').references(() => users.id),
    checkedAt: at('checked_at'),
    checkError: text('check_error'),
    updatedBy: uuid('updated_by'),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.orgId] }), orgIsolation(t.orgId)],
);

/** One person's own switch, and why nothing can be written for them when nothing can. */
export const calendarSyncPeople = pgTable(
  'calendar_sync_people',
  {
    orgId: org(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    optedOut: boolean('opted_out').notNull().default(false),
    /** When the person was told that something is now written to their calendar. */
    noticedAt: at('noticed_at'),
    /** `mailbox`: none found. `denied`: the app is not allowed into it. */
    problem: text('problem'),
    problemAt: at('problem_at'),
    /** Our words with Microsoft's status and error code, never its message. */
    problemDetail: text('problem_detail'),
    /** The address the problem is about: another address is tried afresh. */
    problemMailbox: text('problem_mailbox'),
    /** Microsoft asked to wait until then. */
    notBefore: at('not_before'),
    /** When a refusal of this person was part of a pause: refused again after that is theirs. */
    heldAt: at('held_at'),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId] }),
    check('calendar_sync_people_problem_ck', sql`${t.problem} in ('mailbox', 'denied')`),
    orgIsolation(t.orgId),
  ],
);

/**
 * One entry wanted in, or written to, one mailbox: the outbox and the record in one. `id` is also
 * the mark the entry carries in Microsoft, so that the app can tell its own entries. A `wanted` of
 * null means the entry is to be taken out.
 */
export const calendarSyncItems = pgTable(
  'calendar_sync_items',
  {
    id: id(),
    orgId: org(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind').notNull(),
    sourceId: uuid('source_id').notNull(),
    mailbox: text('mailbox').notNull(),
    wanted: jsonb('wanted').$type<CalendarEventPayload>(),
    wantedHash: text('wanted_hash'),
    /** What Microsoft last accepted. */
    sentHash: text('sent_hash'),
    eventId: text('event_id'),
    /** A create was sent and its answer is not known. */
    maybeCreated: boolean('maybe_created').notNull().default(false),
    /** Goes up when a removed entry is wanted again, so that its create is a new one. */
    generation: integer('generation').notNull().default(0),
    state: text('state').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: at('next_attempt_at'),
    claimedAt: at('claimed_at'),
    lastError: text('last_error'),
    /** When the entry is over. One that is over is left where it is. */
    endsAt: at('ends_at').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('calendar_sync_items_source_uq').on(t.orgId, t.userId, t.kind, t.sourceId, t.mailbox),
    index('calendar_sync_items_due_idx').on(t.orgId, t.state),
    check(
      'calendar_sync_items_kind_ck',
      sql`${t.kind} in ('leave', 'holiday', 'interview', 'training', 'check')`,
    ),
    check(
      'calendar_sync_items_state_ck',
      sql`${t.state} in ('pending', 'written', 'failed', 'removed')`,
    ),
    orgIsolation(t.orgId),
  ],
);
