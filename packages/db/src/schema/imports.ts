import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';

/*
 * Excel import runs (CORE-11, WP-04). One row per committed import; the unique idempotency key
 * (spec + file hash, or the caller's key) makes re-running the same file a no-op.
 */

export const importRunStatus = pgEnum('import_run_status', ['committed']);

export const importRuns = pgTable(
  'import_runs',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    specKey: text('spec_key').notNull(),
    specVersion: integer('spec_version').notNull(),
    fileName: text('file_name').notNull(),
    fileSha256: text('file_sha256').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    status: importRunStatus('status').notNull().default('committed'),
    rowCount: integer('row_count').notNull(),
    warningCount: integer('warning_count').notNull().default(0),
    /** What the spec's commit function reported, e.g. `{ created: 3, updated: 1 }`. */
    summary: jsonb('summary'),
    committedBy: uuid('committed_by'),
    committedAt: timestamp('committed_at', { withTimezone: true }).notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('import_runs_idempotency_uq').on(t.orgId, t.specKey, t.idempotencyKey),
    index('import_runs_spec_idx').on(t.orgId, t.specKey),
    orgIsolation(t.orgId),
  ],
);
