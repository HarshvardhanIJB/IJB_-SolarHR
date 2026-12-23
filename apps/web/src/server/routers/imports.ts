import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { hasPermission } from '@solarhr/core';
import {
  createTemplate as createTemplateWorkbook,
  departmentImportSpec,
  dryRunImport,
  exportRecords,
  getImportSpec,
  listImportSpecs,
  runImport,
  type DryRunReport,
} from '@solarhr/core/excel';
import { APPROVAL_ONLY_SPECS } from '@solarhr/module-migration';
import { authedProcedure, router } from '../trpc';

/*
 * Excel import / export (CORE-11). Specs are declared by modules; this router only moves files.
 * Workbooks travel as base64 in JSON (limit 5 MB decoded). Every procedure checks the spec's own
 * permissions; commits run in one transaction and are idempotent per file.
 */

// Registered specs. Modules add theirs by importing their spec before this router is used.
void departmentImportSpec;

const specKey = z.string().max(80);
const file = {
  fileName: z.string().trim().min(1).max(200),
  /** The workbook, base64. */
  contentBase64: z.string().min(1).max(7_200_000),
};

const decode = (contentBase64: string) => Buffer.from(contentBase64, 'base64');

function specOrThrow(key: string) {
  try {
    return getImportSpec(key);
  } catch {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'errors.excel.unknownSpec' });
  }
}

/** The report for clients: the annotated workbook as base64 instead of a Buffer. */
function publicReport(report: DryRunReport) {
  const { annotated, ...rest } = report;
  return { ...rest, annotatedBase64: annotated ? annotated.toString('base64') : null };
}

export const imports = router({
  /** Imports the signed-in user may run or export. */
  specs: authedProcedure.query(({ ctx }) =>
    listImportSpecs().map((spec) => ({
      key: spec.key,
      title: spec.title,
      version: spec.version,
      columns: spec.columns.map((column) => ({
        key: column.key,
        header: column.header,
        type: column.type,
        required: column.required ?? false,
        note: column.note ?? null,
      })),
      canImport: hasPermission(ctx.actor, spec.permissions.import),
      canExport: hasPermission(ctx.actor, spec.permissions.export),
    })),
  ),

  template: authedProcedure.input(z.object({ specKey })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => ({
      fileName: `${input.specKey}-template.xlsx`,
      contentBase64: (await createTemplateWorkbook(s, specOrThrow(input.specKey))).toString(
        'base64',
      ),
    })),
  ),

  export: authedProcedure.input(z.object({ specKey })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const result = await exportRecords(s, specOrThrow(input.specKey));
      return {
        fileName: `${input.specKey}-export.xlsx`,
        contentBase64: result.bytes.toString('base64'),
        rows: result.rows,
        sensitiveRevealed: result.revealed,
      };
    }),
  ),

  /** Validates the file and reports every problem by row and column. Writes nothing. */
  dryRun: authedProcedure.input(z.object({ specKey, ...file })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) =>
      publicReport(
        await dryRunImport(s, specOrThrow(input.specKey), {
          fileName: input.fileName,
          bytes: decode(input.contentBase64),
        }),
      ),
    ),
  ),

  /** Commits the file in one transaction, or reports why not. The same file never imports twice. */
  commit: authedProcedure
    .input(z.object({ specKey, ...file, idempotencyKey: z.string().max(120).optional() }))
    .mutation(async ({ ctx, input }) => {
      // Pay, identifiers and balances are committed only on a second person's approval (go-live checklist).
      if (APPROVAL_ONLY_SPECS.includes(input.specKey)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.excel.needsApproval' });
      }
      const outcome = await runImport(
        ctx.db,
        ctx.actor,
        specOrThrow(input.specKey),
        { fileName: input.fileName, bytes: decode(input.contentBase64) },
        input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {},
      );
      if (outcome.status === 'rejected') {
        return { status: 'rejected' as const, report: publicReport(outcome.report) };
      }
      if (outcome.status === 'already_imported') return outcome;
      return { status: 'committed' as const, runId: outcome.runId, summary: outcome.summary };
    }),
});
