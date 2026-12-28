import { randomUUID } from 'node:crypto';
import type { ScopedSession } from '@solarhr/core';
import { AUDIT_EXPORT } from '../constants';
import { fieldsUsed, type QueryDef } from '../pure/query';
import { builtBytes, builtFileName, MEDIA_TYPES, shortNotice, type BuiltFormat } from './files';
import { FILE_ROWS, runDataset, type BuiltResult, type BuildOptions } from './run';
import { need, runSaved } from './saved';

/*
 * Taking a built report away. The file is made in the request under the taker's own rights, and
 * every one leaves a record of who took which report and how many rows.
 */

export type ExportSource = { reportId: string } | { datasetId: string; query: QueryDef };

export interface BuiltFile {
  fileName: string;
  mediaType: string;
  base64: string;
  rows: number;
  truncated: BuiltResult['truncated'];
  /** The file is not the whole report: its first line says what is missing. */
  short: boolean;
}

export async function exportBuilt(
  s: ScopedSession,
  source: ExportSource,
  format: BuiltFormat,
  options: BuildOptions = {},
): Promise<BuiltFile> {
  need(s, 'reports.report.export');
  const run = { rowLimit: FILE_ROWS, ...options };
  const reportId = 'reportId' in source ? source.reportId : undefined;
  let result: BuiltResult;
  let name: string;
  if ('reportId' in source) {
    const saved = await runSaved(s, { id: source.reportId }, run);
    result = saved;
    name = saved.name;
  } else {
    result = await runDataset(s, source, run);
    name = result.datasetId.replace(/_/g, ' ');
  }
  const bytes = await builtBytes(s, format, {
    title: name,
    columns: result.columns,
    rows: result.rows,
    notice: shortNotice(result),
  });
  await s.audit({
    action: 'reports.export',
    entityType: AUDIT_EXPORT,
    entityId: reportId ?? randomUUID(),
    metadata: {
      reportId: reportId ?? null,
      dataset: result.datasetId,
      format,
      // Which columns were used, never what was looked for in them.
      columns: [...fieldsUsed(result.query)],
      rows: result.rows.length,
      truncated: result.truncated !== null,
      notes: result.notes,
      delivery: 'download',
    },
  });
  return {
    fileName: builtFileName(name, result.today, format),
    mediaType: MEDIA_TYPES[format],
    base64: bytes.toString('base64'),
    rows: result.rows.length,
    truncated: result.truncated,
    short: result.truncated !== null || result.notes.length > 0,
  };
}
