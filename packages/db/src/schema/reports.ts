import { sql, type SQL } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { roles } from './access';
import { appRole, id, orgIsolation, timestamps } from './_shared';
import { users } from './auth';
import { documents } from './documents';
import { orgs } from './org';

/** The signed-in person of the scoped transaction; NULL for a system job. */
const currentUserSql = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

/**
 * On top of the organisation policy: a person sees and writes their own requests only. A system
 * job (no user) reaches them all, to remove expired files.
 */
function requesterOnly(column: AnyPgColumn) {
  const allowed: SQL = sql`${currentUserSql} is null or ${column} = ${currentUserSql}`;
  return pgPolicy('requester_only', {
    as: 'restrictive',
    for: 'all',
    to: appRole,
    using: allowed,
    withCheck: allowed,
  });
}

/**
 * A report file the worker makes (WP-60): large Excel files and every PDF. The record of who took
 * what is the audit log; this row carries the job from asked to ready and says until when the
 * requester may download it. Only the requester ever reads the file.
 */
export const reportExports = pgTable(
  'report_exports',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id),
    /** The registry id of the report, e.g. `people.headcount`. */
    reportId: text('report_id').notNull(),
    format: text('format').notNull(),
    /** The filters as applied when asked (defaults filled in), so the file shows what was on screen. */
    filters: jsonb('filters').$type<Record<string, string>>().notNull(),
    status: text('status').notNull().default('queued'),
    rowCount: integer('row_count'),
    /** A fingerprint of the requester's rights when the file was made; a change refuses the file. */
    rights: text('rights'),
    documentId: uuid('document_id').references(() => documents.id),
    errorCode: text('error_code'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('report_exports_requester_idx').on(t.orgId, t.requestedBy, t.createdAt),
    index('report_exports_status_idx').on(t.status),
    check('report_exports_format_ck', sql`${t.format} in ('xlsx', 'pdf')`),
    check(
      'report_exports_status_ck',
      sql`${t.status} in ('queued', 'running', 'ready', 'failed', 'expired')`,
    ),
    orgIsolation(t.orgId),
    requesterOnly(t.requestedBy),
  ],
);

/*
 * The report builder (WP-61a, RPT-03). A saved report is a definition only: which dataset, which
 * columns, filters, groups and order. It holds no rows; whoever opens it runs it under their own
 * rights. The services decide who sees a definition (its owner, and whom it is shared with).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const ownerRef = () =>
  uuid('owner_id')
    .notNull()
    .references(() => users.id);

export const savedReports = pgTable(
  'saved_reports',
  {
    id: id(),
    orgId: orgRef(),
    ownerId: ownerRef(),
    name: text('name').notNull(),
    datasetId: text('dataset_id').notNull(),
    query: jsonb('query').$type<Record<string, unknown>>().notNull(),
    ...timestamps(),
  },
  (t) => [index('saved_reports_owner_idx').on(t.orgId, t.ownerId), orgIsolation(t.orgId)],
);

/** Whom a saved report is shared with: a role or one person, never both. */
export const savedReportShares = pgTable(
  'saved_report_shares',
  {
    id: id(),
    orgId: orgRef(),
    reportId: uuid('report_id')
      .notNull()
      .references(() => savedReports.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id').references(() => roles.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id),
    ...timestamps(),
  },
  (t) => [
    unique('saved_report_shares_role_uq').on(t.reportId, t.roleId),
    unique('saved_report_shares_user_uq').on(t.reportId, t.userId),
    check('saved_report_shares_one_ck', sql`num_nonnulls(${t.roleId}, ${t.userId}) = 1`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A saved report sent on a timetable to the person who set it, run with their rights as they are
 * at that moment. Only they read their schedules.
 */
export const reportSchedules = pgTable(
  'report_schedules',
  {
    id: id(),
    orgId: orgRef(),
    ownerId: ownerRef(),
    /** Null once the report is removed: the next run says so, pauses and tells the owner. */
    reportId: uuid('report_id').references(() => savedReports.id, { onDelete: 'set null' }),
    frequency: text('frequency').notNull(),
    /** HH:MM in the organisation's time zone. */
    atTime: text('at_time').notNull(),
    weekDay: integer('week_day'),
    monthDay: integer('month_day'),
    format: text('format').notNull(),
    status: text('status').notNull().default('active'),
    /** Why it was paused by the system; null when a person paused it. */
    pausedReason: text('paused_reason'),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull(),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('report_schedules_due_idx').on(t.status, t.nextRunAt),
    index('report_schedules_owner_idx').on(t.orgId, t.ownerId),
    check('report_schedules_frequency_ck', sql`${t.frequency} in ('daily', 'weekly', 'monthly')`),
    check('report_schedules_format_ck', sql`${t.format} in ('xlsx', 'csv')`),
    check('report_schedules_status_ck', sql`${t.status} in ('active', 'paused')`),
    check('report_schedules_time_ck', sql`${t.atTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check(
      'report_schedules_day_ck',
      // `between` alone lets NULL through a CHECK: the day must be there as well.
      sql`(${t.frequency} <> 'weekly' or (${t.weekDay} is not null and ${t.weekDay} between 1 and 7))
        and (${t.frequency} <> 'monthly'
          or (${t.monthDay} is not null and ${t.monthDay} between 1 and 31))`,
    ),
    orgIsolation(t.orgId),
    requesterOnly(t.ownerId),
  ],
);

/** What each scheduled run did: the file it made, or why it made none. */
export const reportDeliveries = pgTable(
  'report_deliveries',
  {
    id: id(),
    orgId: orgRef(),
    ownerId: ownerRef(),
    scheduleId: uuid('schedule_id').references(() => reportSchedules.id, { onDelete: 'set null' }),
    /** The saved report and its name as they were; the report may be gone since. */
    reportId: uuid('report_id').notNull(),
    reportName: text('report_name').notNull(),
    status: text('status').notNull(),
    format: text('format').notNull(),
    rowCount: integer('row_count'),
    truncated: boolean('truncated').notNull().default(false),
    errorCode: text('error_code'),
    /** A fingerprint of the owner's rights when the file was made; a change refuses the file. */
    rights: text('rights'),
    documentId: uuid('document_id').references(() => documents.id),
    ranAt: timestamp('ran_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('report_deliveries_owner_idx').on(t.orgId, t.ownerId, t.ranAt),
    index('report_deliveries_schedule_idx').on(t.scheduleId, t.ranAt),
    check('report_deliveries_status_ck', sql`${t.status} in ('ready', 'failed', 'expired')`),
    orgIsolation(t.orgId),
    requesterOnly(t.ownerId),
  ],
);

/** Tiles made from saved reports, arranged by one person and shared like a report. */
export const reportDashboards = pgTable(
  'report_dashboards',
  {
    id: id(),
    orgId: orgRef(),
    ownerId: ownerRef(),
    name: text('name').notNull(),
    tiles: jsonb('tiles').$type<Record<string, unknown>[]>().notNull().default([]),
    ...timestamps(),
  },
  (t) => [index('report_dashboards_owner_idx').on(t.orgId, t.ownerId), orgIsolation(t.orgId)],
);

export const reportDashboardShares = pgTable(
  'report_dashboard_shares',
  {
    id: id(),
    orgId: orgRef(),
    dashboardId: uuid('dashboard_id')
      .notNull()
      .references(() => reportDashboards.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id').references(() => roles.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id),
    ...timestamps(),
  },
  (t) => [
    unique('report_dashboard_shares_role_uq').on(t.dashboardId, t.roleId),
    unique('report_dashboard_shares_user_uq').on(t.dashboardId, t.userId),
    check('report_dashboard_shares_one_ck', sql`num_nonnulls(${t.roleId}, ${t.userId}) = 1`),
    orgIsolation(t.orgId),
  ],
);
