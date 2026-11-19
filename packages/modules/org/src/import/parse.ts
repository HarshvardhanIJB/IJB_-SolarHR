import ExcelJS from 'exceljs';
import { ValidationError } from '@solarhr/core';
import { assertSafeWorkbookFile } from '@solarhr/core/excel';
import type { HierarchyRow } from './types';

/*
 * Reads the company's hierarchy workbook. Its shape (kept in the invented fixture too):
 *  - title and subtitle rows (merged), then a header row, then a blank row;
 *  - one row per seat; the department is written only on the first row of its group and the rows
 *    below it are blank (so it is carried forward); blank spacer rows between groups;
 *  - no reports-to column; the legal entity appears only as free text in the "Remark" column;
 *  - a vacant seat has a grade and designation but no name; e-mail cells are hyperlinks;
 *    phone numbers are numbers or text with spaces.
 * Nothing is evaluated: formula cells are rejected.
 */

type Field =
  | 'srNo'
  | 'dept'
  | 'name'
  | 'grade'
  | 'designation'
  | 'phone'
  | 'email'
  | 'experience'
  | 'totalExperience'
  | 'roles'
  | 'remark';

const flat = (value: unknown) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** Which field a header text names (matched loosely: the file has typos). */
export function fieldOfHeader(header: string): Field | null {
  const h = flat(header);
  if (/^sr(no|\.)?|^srno|^sno|^serial/.test(h) || h === 'no') return 'srNo';
  if (h === 'dept' || h === 'department') return 'dept';
  if (h.includes('name')) return 'name';
  if (h === 'grade') return 'grade';
  if (h.includes('designation')) return 'designation';
  if (h.includes('contact') || h.includes('phone') || h.includes('mobile')) return 'phone';
  if (h.includes('mail')) return 'email';
  if (h.includes('solar') || h.includes('epc')) return 'experience';
  if (h.startsWith('exp')) return 'totalExperience';
  if (h.startsWith('roles') || h.includes('responsib') || h.includes('resposib')) return 'roles';
  if (h.startsWith('remark')) return 'remark';
  return null;
}

type Cell = ExcelJS.Cell;

function textOf(cell: Cell): string | null {
  const value = cell.value;
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if ('formula' in value || 'sharedFormula' in value) {
      throw new ValidationError('errors.org.import.formula');
    }
    if ('richText' in value)
      return (
        value.richText
          .map((part) => part.text)
          .join('')
          .trim() || null
      );
    if ('text' in value) {
      const text = typeof value.text === 'string' ? value.text.trim() : '';
      if (text) return text;
      const link =
        'hyperlink' in value && typeof value.hyperlink === 'string' ? value.hyperlink : '';
      return link.replace(/^mailto:/i, '').trim() || null;
    }
  }
  return null;
}

const VACANT_NAME = /^[\s\-–—.]*$|^(vacant|tbd|tbh|na|n\/a|nil)$/i;

export interface ParsedHierarchy {
  rows: HierarchyRow[];
  headerRow: number;
}

export async function parseHierarchyWorkbook(bytes: Uint8Array): Promise<ParsedHierarchy> {
  assertSafeWorkbookFile(bytes, { maxFileBytes: 5 * 1024 * 1024 });
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as never);
  } catch {
    throw new ValidationError('errors.excel.notAWorkbook');
  }
  const sheet = workbook.worksheets.find((candidate) => candidate.state === 'visible');
  if (!sheet) throw new ValidationError('errors.excel.noSheet');
  if (sheet.rowCount > 2000 || sheet.columnCount > 40)
    throw new ValidationError('errors.excel.tooManyRows');

  // The header row is the first of the top rows that names a person, a grade and a designation.
  let headerRow = 0;
  const columns = new Map<Field, number>();
  for (let r = 1; r <= Math.min(15, sheet.rowCount) && headerRow === 0; r += 1) {
    const found = new Map<Field, number>();
    sheet.getRow(r).eachCell({ includeEmpty: false }, (cell, column) => {
      const text = textOf(cell);
      const field = text ? fieldOfHeader(text) : null;
      if (field && !found.has(field)) found.set(field, column);
    });
    if (found.has('name') && found.has('grade') && found.has('designation')) {
      headerRow = r;
      for (const [field, column] of found) columns.set(field, column);
    }
  }
  if (headerRow === 0) throw new ValidationError('errors.org.import.noHeader');

  const read = (row: ExcelJS.Row, field: Field) => {
    const column = columns.get(field);
    return column ? textOf(row.getCell(column)) : null;
  };

  const rows: HierarchyRow[] = [];
  let dept = '';
  for (let r = headerRow + 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const srText = read(row, 'srNo');
    const name = read(row, 'name');
    const grade = read(row, 'grade');
    const designation = read(row, 'designation');
    const deptHere = read(row, 'dept');
    if (deptHere) dept = deptHere;
    const isData = srText !== null || name !== null || grade !== null || designation !== null;
    if (!isData) continue;
    const srNo = srText && /^\d+(\.0+)?$/.test(srText) ? Number(srText) : null;
    rows.push({
      rowNumber: r,
      srNo,
      dept,
      name: name && !VACANT_NAME.test(name) ? name.replace(/\s+/g, ' ') : null,
      grade,
      designation,
      phoneRaw: read(row, 'phone'),
      email: read(row, 'email')?.toLowerCase() ?? null,
      experience: read(row, 'experience'),
      totalExperience: read(row, 'totalExperience'),
      roles: read(row, 'roles'),
      remark: read(row, 'remark'),
    });
  }
  if (rows.length === 0) throw new ValidationError('errors.org.import.noRows');
  if (rows.length > 1000) throw new ValidationError('errors.excel.tooManyRows');
  return { rows, headerRow };
}
