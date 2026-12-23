import {
  bigint,
  boolean,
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
 * Backup and restore test (WP-64, INT-02). A run row says what happened on one night: the encrypted
 * dump (key, size, checksum, manifest) or one restore test of it (checks, result). The encryption key
 * is never here: it comes from the environment. Documents live in the bucket, so the second table
 * lists every document object with size and checksum, and whether it was copied to a second bucket.
 */

export const backupRunKind = pgEnum('backup_run_kind', ['backup', 'restore_test']);
export const backupRunStatus = pgEnum('backup_run_status', ['running', 'ok', 'failed']);

export const backupSettings = pgTable(
  'backup_settings',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    keepDaily: integer('keep_daily').notNull().default(7),
    keepWeekly: integer('keep_weekly').notNull().default(4),
    keepMonthly: integer('keep_monthly').notNull().default(12),
    /** When the nightly backup and its restore test are due, as HH:MM in the organisation's own time zone. */
    backupAt: text('backup_at').notNull().default('02:00'),
    restoreTestAt: text('restore_test_at').notNull().default('03:00'),
    /** The last problem an administrator was told about (`stale:<date>` or `restore:<run id>`), so it is said once. */
    lastAlertKey: text('last_alert_key'),
    updatedBy: uuid('updated_by'),
    ...timestamps(),
  },
  (t) => [uniqueIndex('backup_settings_org_uq').on(t.orgId), orgIsolation(t.orgId)],
);

export const backupRuns = pgTable(
  'backup_runs',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    kind: backupRunKind('kind').notNull(),
    status: backupRunStatus('status').notNull().default('running'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** Backup: where the encrypted dump is (under the `backups/` prefix). */
    objectKey: text('object_key'),
    manifestKey: text('manifest_key'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    /** Hex SHA-256 of the encrypted file. */
    checksum: text('checksum'),
    /** First characters of the key's digest: says which key sealed the file, never the key. */
    keyFingerprint: text('key_fingerprint'),
    migrationLevel: integer('migration_level'),
    /** Backup: the manifest as written next to the dump. Restore test: not used. */
    manifest: jsonb('manifest'),
    /** Whether the dump was also copied to the second bucket. */
    secondCopy: boolean('second_copy').notNull().default(false),
    /** Restore test: the backup run that was tested. */
    testedRunId: uuid('tested_run_id'),
    /** Restore test: each check with its verdict, in words. */
    checks: jsonb('checks'),
    /** Plain reason, never a connection string or key. */
    error: text('error'),
    /** Restore test: the scratch database it made, written down before it is created and cleared once it is dropped, so an interrupted run can be cleaned up. */
    scratchDatabase: text('scratch_database'),
    /** Set when retention removed the objects. The row stays. */
    prunedAt: timestamp('pruned_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [index('backup_runs_kind_idx').on(t.orgId, t.kind, t.startedAt), orgIsolation(t.orgId)],
);

export const backupDocumentObjects = pgTable(
  'backup_document_objects',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    storageKey: text('storage_key').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    firstRunId: uuid('first_run_id'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    /** When the object was copied to the second bucket (null: not copied). */
    copiedAt: timestamp('copied_at', { withTimezone: true }),
    /** Which second bucket it went to (a short digest of its address), so a changed bucket is copied to again. */
    copiedTo: text('copied_to'),
    /** Set when the document was purged for retention: the object is gone from both buckets and no longer counts. */
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    /** Set when the bucket no longer has the object, or holds different bytes. */
    problem: text('problem'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('backup_document_objects_key_uq').on(t.orgId, t.storageKey),
    orgIsolation(t.orgId),
  ],
);
