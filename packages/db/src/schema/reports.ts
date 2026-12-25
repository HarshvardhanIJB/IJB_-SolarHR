import { sql, type SQL } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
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
