import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';

/*
 * Data migration batches (WP-64, INT-01). One row per uploaded import file that carries people data,
 * identifiers, leave balances or pay: uploaded by one user, committed on a second user's approval.
 * The parsed rows wait here sealed with the field cipher (`payload_enc`) and are blanked the moment
 * the batch is committed or rejected, so a file with pay in it is not kept readable. The original
 * file is never stored at all. Totals of pay are sealed too.
 */

export const GO_LIVE_STEP_VALUES = ['leave', 'pay'] as const;
export const GO_LIVE_STATUS_VALUES = [
  'dry_run_errors',
  'dry_run_clean',
  'awaiting_approval',
  'committed',
  'rejected',
] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const goLiveBatches = pgTable(
  'go_live_batches',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    step: text('step').notNull(),
    specKey: text('spec_key').notNull(),
    fileName: text('file_name').notNull(),
    fileSha256: text('file_sha256').notNull(),
    status: text('status').notNull(),
    rowCount: integer('row_count').notNull().default(0),
    warningCount: integer('warning_count').notNull().default(0),
    /** Problems by row and column, in words (never a cell value). At most 200 are kept. */
    issues: jsonb('issues').$type<
      {
        severity: 'error' | 'warning';
        row: number;
        column?: string;
        code: string;
        message: string;
      }[]
    >(),
    /** Totals read from the file at upload (no pay): leave milli-days by type code, row counts. */
    sourceTotals: jsonb('source_totals').$type<Record<string, unknown>>(),
    /** Monthly gross read from the file, sealed: shown only to someone with the pay permission. */
    payTotalEnc: text('pay_total_enc'),
    /** Worksheet rows outside the grade's band: exceptions the approver accepts, row by row, or sends the batch back. */
    exceptionRows: jsonb('exception_rows').$type<number[]>(),
    /** The approver's decision on each exception, by worksheet row: who accepted it and when. A batch needs all of them before it can be approved. */
    exceptionDecisions:
      jsonb('exception_decisions').$type<Record<string, { by: string; at: string }>>(),
    /** The parsed rows, sealed. Blank (null) once the batch is committed or rejected. */
    payloadEnc: text('payload_enc'),
    payloadPurgedAt: timestamp('payload_purged_at', { withTimezone: true }),
    approvalRequestId: uuid('approval_request_id'),
    summary: jsonb('summary').$type<Record<string, unknown>>(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    committedAt: timestamp('committed_at', { withTimezone: true }),
    approvedBy: uuid('approved_by'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    // The same file in the same spec is one batch: a rerun changes nothing.
    uniqueIndex('go_live_batches_file_uq')
      .on(t.orgId, t.specKey, t.fileSha256)
      .where(sql`${t.status} in ('dry_run_clean', 'awaiting_approval', 'committed')`),
    index('go_live_batches_step_idx').on(t.orgId, t.step, t.createdAt),
    check('go_live_batches_step_ck', sql`${t.step} in (${list(GO_LIVE_STEP_VALUES)})`),
    check('go_live_batches_status_ck', sql`${t.status} in (${list(GO_LIVE_STATUS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);
