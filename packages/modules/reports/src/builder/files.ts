import ExcelJS from 'exceljs';
import type { ScopedSession } from '@solarhr/core';
import {
  exportToBuffer,
  neutralizeCell,
  type ColumnDef,
  type ImportSpec,
} from '@solarhr/core/excel';
import { CSV_TYPE, XLSX_TYPE } from '../constants';
import { HIDDEN_WORDS, type OutColumn } from '../pure/query';
import type { Cell } from '../pure/format';
import type { BuiltResult } from './run';

/*
 * A built report as a file. It is written from the result the screen would show the same person, so
 * a file never holds a row or a column they could not see. A file that is not whole says so on its
 * first line.
 */

export const BUILT_FORMATS = ['xlsx', 'csv'] as const;
export type BuiltFormat = (typeof BUILT_FORMATS)[number];

export const MEDIA_TYPES: Record<BuiltFormat, string> = { xlsx: XLSX_TYPE, csv: CSV_TYPE };

/** What the first line of a short file says; null when the file is whole. */
export function shortWords(truncated: BuiltResult['truncated'], rows: number): string | null {
  const count = rows.toLocaleString('en-IN');
  if (truncated === 'result')
    return `Not the whole report: only the first ${count} rows are in this file.`;
  if (truncated === 'source')
    return `Not the whole report: there were too many records to read, so rows and totals cover only part of them.`;
  return null;
}

/** Everything a result leaves out, as one line for a file or a message; null when it is whole. */
export function shortNotice(result: {
  truncated: BuiltResult['truncated'];
  rows: readonly unknown[];
  notes: readonly string[];
}): string | null {
  const words = [shortWords(result.truncated, result.rows.length), ...result.notes];
  return words.filter(Boolean).join(' ') || null;
}

export interface Sheet {
  title: string;
  columns: readonly OutColumn[];
  rows: readonly Record<string, Cell>[];
  notice: string | null;
}

/** Paise to rupees with two places, exactly; never through floating point. */
export function rupees(paise: string): string {
  const value = BigInt(paise);
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

const isNumber = (type: OutColumn['type']) =>
  type === 'integer' || type === 'decimal' || type === 'money';

export function csvBytes(sheet: Sheet): Buffer {
  const quote = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const cell = (column: OutColumn, value: Cell | undefined): string => {
    if (value === null || value === undefined || value === '') return '';
    if (value === HIDDEN_WORDS) return HIDDEN_WORDS;
    // A figure is written as it is: a minus sign is not the start of a formula.
    if (column.type === 'money') return rupees(String(value));
    if (isNumber(column.type)) return String(value);
    return quote(neutralizeCell(String(value)));
  };
  const lines = [
    ...(sheet.notice ? [quote(sheet.notice)] : []),
    sheet.columns.map((c) => quote(neutralizeCell(c.label))).join(','),
    ...sheet.rows.map((row) => sheet.columns.map((c) => cell(c, row[c.key])).join(',')),
  ];
  // The mark at the start is how a spreadsheet knows the text is UTF-8.
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}

/** Two columns may not carry one heading in the workbook kit. */
function headings(columns: readonly OutColumn[]): string[] {
  const seen = new Map<string, number>();
  return columns.map((c) => {
    const n = (seen.get(c.label) ?? 0) + 1;
    seen.set(c.label, n);
    return n === 1 ? c.label : `${c.label} (${n})`;
  });
}

/** Excel through core's kit: typed cells, formula-safe text, money as exact rupee text. */
export async function xlsxBytes(s: ScopedSession, sheet: Sheet): Promise<Buffer> {
  const labels = headings(sheet.columns);
  // A column holding a cell the reader may not see is written as text, so the words survive.
  const hidden = new Set(
    sheet.columns
      .filter((c) => sheet.rows.some((row) => row[c.key] === HIDDEN_WORDS))
      .map((c) => c.key),
  );
  const columns: ColumnDef[] = sheet.columns.map((c, i) => ({
    key: c.key,
    header: labels[i]!,
    type: hidden.has(c.key)
      ? 'text'
      : c.type === 'masked' || c.type === 'choice'
        ? 'text'
        : (c.type as ColumnDef['type']),
    example: '',
    allowFormulaChars: true,
  }));
  const rows = sheet.rows.map((row) =>
    Object.fromEntries(
      sheet.columns.map((c) => {
        const value = row[c.key];
        if (value === null || value === undefined) return [c.key, undefined];
        if (c.type === 'money' && value !== HIDDEN_WORDS) return [c.key, BigInt(String(value))];
        return [c.key, value];
      }),
    ),
  );
  const spec: ImportSpec = {
    key: 'report',
    version: 1,
    title: sheet.title,
    sheetName: sheet.title.replace(/[[\]:*?/\\']/g, ' ').slice(0, 31) || 'Report',
    columns,
    permissions: { import: 'reports.report.export', export: 'reports.report.export' },
    commit: async () => undefined,
    exportRows: async () => rows,
  };
  const { bytes } = await exportToBuffer(spec, { s, now: new Date() }, { reveal: true });
  if (!sheet.notice) return bytes;
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  const data = book.worksheets[0]!;
  data.spliceRows(1, 0, [sheet.notice]);
  data.views = [{ state: 'frozen', ySplit: 2 }];
  return Buffer.from(await book.xlsx.writeBuffer());
}

export const builtBytes = (s: ScopedSession, format: BuiltFormat, sheet: Sheet): Promise<Buffer> =>
  format === 'csv' ? Promise.resolve(csvBytes(sheet)) : xlsxBytes(s, sheet);

export function builtFileName(name: string, today: string, format: BuiltFormat): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'report';
  return `${slug}-${today}.${format}`;
}
