import ExcelJS from 'exceljs';
import { ValidationError } from '../errors';
import { ISSUES_HEADER, SPEC_SHEET, limitsOf, type ImportSpec } from './spec';
import { assertSafeWorkbookFile } from './safety';

/*
 * Reads an uploaded workbook into a plain table of raw cells. Nothing is evaluated: a formula
 * cell is reported as a formula, never as its result. Limits are checked before and during reading.
 */

/** A raw cell: what the file holds, with formulas and rich objects flattened to a marker. */
export type RawCell =
  | { kind: 'empty' }
  | { kind: 'formula'; formula: string }
  | { kind: 'error' }
  | { kind: 'value'; value: string | number | boolean | Date };

export interface RawTable {
  /** Header texts by 1-based column number. */
  headers: Map<number, string>;
  /** Data rows by worksheet row number. */
  rows: { rowNumber: number; cells: Map<number, RawCell> }[];
  meta: { specKey?: string; specVersion?: number } | null;
}

function toRaw(value: ExcelJS.CellValue): RawCell {
  if (value === null || value === undefined || value === '') return { kind: 'empty' };
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return { kind: 'value', value };
  }
  if (value instanceof Date) return { kind: 'value', value };
  if (typeof value === 'object') {
    if ('formula' in value)
      return { kind: 'formula', formula: String(value.formula ?? '').slice(0, 200) };
    if ('sharedFormula' in value)
      return { kind: 'formula', formula: String(value.sharedFormula ?? '').slice(0, 200) };
    if ('error' in value) return { kind: 'error' };
    if ('richText' in value) {
      const text = value.richText.map((part) => part.text).join('');
      return text ? { kind: 'value', value: text } : { kind: 'empty' };
    }
    if ('text' in value) {
      // Hyperlink cell: keep the visible text, drop the link target.
      const text = typeof value.text === 'string' ? value.text : '';
      return text ? { kind: 'value', value: text } : { kind: 'empty' };
    }
  }
  return { kind: 'error' };
}

/** Loads the data sheet (the spec's sheet name, else the first visible sheet) and the hidden meta sheet. */
export async function readWorkbook(spec: ImportSpec, bytes: Uint8Array): Promise<RawTable> {
  const limits = limitsOf(spec);
  assertSafeWorkbookFile(bytes, limits);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as never);
  } catch {
    throw new ValidationError('errors.excel.notAWorkbook');
  }
  const sheetName = spec.sheetName ?? 'Data';
  const sheet =
    workbook.getWorksheet(sheetName) ??
    workbook.worksheets.find((candidate) => candidate.state === 'visible');
  if (!sheet) throw new ValidationError('errors.excel.noSheet');
  if (sheet.columnCount > limits.maxColumns)
    throw new ValidationError('errors.excel.tooManyColumns');

  const headers = new Map<number, string>();
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, column) => {
    const raw = toRaw(cell.value);
    if (raw.kind === 'value') headers.set(column, String(raw.value).trim());
  });
  const rows: RawTable['rows'] = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const cells = new Map<number, RawCell>();
    row.eachCell({ includeEmpty: false }, (cell, column) => {
      if (column <= limits.maxColumns) cells.set(column, toRaw(cell.value));
    });
    // Rows that only carry formatting or dropdowns are not data.
    if ([...cells.values()].some((cell) => cell.kind !== 'empty')) rows.push({ rowNumber, cells });
  });

  // Header and one example row are allowed on top of the data rows.
  if (rows.length > limits.maxRows + 1) throw new ValidationError('errors.excel.tooManyRows');

  let meta: RawTable['meta'] = null;
  const metaSheet = workbook.getWorksheet(SPEC_SHEET);
  if (metaSheet) {
    meta = {};
    metaSheet.eachRow((row) => {
      const key = String(row.getCell(1).value ?? '');
      const value = row.getCell(2).value;
      if (key === 'specKey' && typeof value === 'string') meta!.specKey = value;
      if (key === 'specVersion' && (typeof value === 'number' || typeof value === 'string')) {
        meta!.specVersion = Number(value);
      }
    });
  }
  return { headers, rows, meta };
}

export { ISSUES_HEADER };
