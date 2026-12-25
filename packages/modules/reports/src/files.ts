import ExcelJS from 'exceljs';
import type { ScopedSession } from '@solarhr/core';
import { exportToBuffer, type ColumnDef, type ImportSpec } from '@solarhr/core/excel';
import { formatCell, formatDay, isNumeric } from './pure/format';
import type { ReportResult } from './run';

/*
 * The two file formats of a report. Both are written from the result the screen shows (same rows,
 * same columns, same masking), so neither can hold more than its reader saw.
 */

/** Excel through core's kit: typed cells, formula-safe text, money as exact rupee text. */
export async function workbookOf(s: ScopedSession, report: ReportResult): Promise<Buffer> {
  const columns: ColumnDef[] = report.columns.map((c) => ({
    key: c.key,
    header: c.header,
    type:
      c.type === 'percent'
        ? 'decimal'
        : c.type === 'masked'
          ? 'text'
          : (c.type as ColumnDef['type']),
    example: '',
    allowFormulaChars: true,
  }));
  const rows = report.rows.map((row) =>
    Object.fromEntries(
      report.columns.map((c) => {
        const value = row[c.key];
        if (value === null || value === undefined) return [c.key, undefined];
        return [c.key, c.type === 'money' ? BigInt(String(value)) : value];
      }),
    ),
  );
  const spec: ImportSpec = {
    key: report.id,
    version: 1,
    title: report.title,
    sheetName: report.title.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31),
    columns,
    permissions: { import: 'reports.report.export', export: 'reports.report.export' },
    commit: async () => undefined,
    exportRows: async () => rows,
  };
  const { bytes } = await exportToBuffer(spec, { s, now: new Date() }, { reveal: true });
  if (!report.notice) return bytes;
  // What was left out travels with the file, on a sheet of its own: the data sheet stays data.
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  book.addWorksheet('About this file').addRow([report.notice]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The filters in words, for the head of the PDF. */
export function filterWords(report: ReportResult): string {
  const parts = report.filterViews.flatMap((view) => {
    const value = report.filters[view.key];
    if (!value) return [];
    const shown =
      view.type === 'date'
        ? formatDay(value)
        : (view.options?.find((o) => o.value === value)?.label ?? value);
    return [`${view.label}: ${shown}`];
  });
  return parts.join(' · ');
}

export function pdfHtml(report: ReportResult, fontCss: string): string {
  const head = report.columns
    .map((c) => `<th class="${isNumeric(c.type) ? 'n' : ''}">${escape(c.header)}</th>`)
    .join('');
  const body = report.rows
    .map(
      (row) =>
        `<tr>${report.columns
          .map(
            (c) =>
              `<td class="${isNumeric(c.type) ? 'n' : ''}">${escape(formatCell(c.type, row[c.key]))}</td>`,
          )
          .join('')}</tr>`,
    )
    .join('');
  const filters = filterWords(report);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(report.title)}</title><style>
${fontCss}
body{font-family:'Inter Variable',Inter,Arial,sans-serif;color:black;font-size:8px;margin:0}
h1{font-size:15px;margin:0 0 4px}
p{margin:0 0 4px;color:dimgray}
table{width:100%;border-collapse:collapse;margin-top:8px}
th,td{border-bottom:1px solid silver;padding:3px 4px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
thead{display:table-header-group}
tr{break-inside:avoid}
.n{text-align:right;font-variant-numeric:tabular-nums}
</style></head><body>
<h1>${escape(report.title)}</h1>
<p>${escape(report.note)}</p>${report.notice ? `\n<p><strong>${escape(report.notice)}</strong></p>` : ''}
<p>${escape([filters, `Made on ${formatDay(report.today)}`, `${report.rows.length} rows`].filter(Boolean).join(' · '))}</p>
<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
</body></html>`;
}

export const fileNameOf = (report: ReportResult, format: 'xlsx' | 'pdf'): string =>
  `${report.id.replace(/[^a-z0-9]+/g, '-')}-${report.today}.${format}`;
