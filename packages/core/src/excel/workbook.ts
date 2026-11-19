import { PassThrough, type Writable } from 'node:stream';
import ExcelJS from 'exceljs';
import {
  ISSUES_HEADER,
  SPEC_SHEET,
  type CellValue,
  type ColumnDef,
  type ImportContext,
  type ImportSpec,
  type RowIssue,
} from './spec';
import type { RawTable } from './read';
import { maskForExport, neutralizeCell } from './safety';

/*
 * Workbook generation: the template (header notes, dropdowns, one example row, hidden spec sheet),
 * the export (same layout, so it can be edited and imported again) and the annotated error file.
 */

const HEADER_FILL = 'FFF5F5F7';
const REQUIRED_FILL = 'FFFFF4E5';
const ERROR_FILL = 'FFFDE7E9';
const WARNING_FILL = 'FFFFF8E1';
const SAMPLE_ROWS = 1000;

const sheetNameOf = (spec: ImportSpec) => spec.sheetName ?? 'Data';

async function listValues(
  column: ColumnDef,
  ctx: ImportContext,
): Promise<readonly string[] | undefined> {
  if (column.type === 'boolean') return ['Yes', 'No'];
  if (column.allowed)
    return typeof column.allowed === 'function' ? column.allowed(ctx) : column.allowed;
  if (column.lookup) return [...(await column.lookup.load(ctx)).keys()].slice(0, 500);
  return undefined;
}

function metaRows(
  spec: ImportSpec,
  kind: 'template' | 'export' | 'annotated',
  now: Date,
): [string, string | number][] {
  return [
    ['specKey', spec.key],
    ['specVersion', spec.version],
    ['kind', kind],
    ['generated', now.toISOString()],
    ['columns', spec.columns.map((column) => column.key).join(',')],
  ];
}

/** Template workbook: instructions, data sheet with notes, dropdowns and an example row. */
export async function buildTemplateWorkbook(spec: ImportSpec, ctx: ImportContext): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SolarHR';
  const data = workbook.addWorksheet(sheetNameOf(spec), {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const guide = workbook.addWorksheet('Instructions');
  const lists = workbook.addWorksheet('_lists', { state: 'veryHidden' });

  data.columns = spec.columns.map((column) => ({
    header: column.header,
    key: column.key,
    width: Math.max(14, column.header.length + 4),
  }));
  const header = data.getRow(1);
  header.font = { bold: true };
  for (const [index, column] of spec.columns.entries()) {
    const cell = header.getCell(index + 1);
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: column.required ? REQUIRED_FILL : HEADER_FILL },
    };
    cell.note = [column.required ? 'Required.' : 'Optional.', column.note]
      .filter(Boolean)
      .join(' ');
  }

  // Example row, clearly marked: the importer ignores it while it is unchanged.
  const example = data.addRow(
    spec.columns.map((column) => (column.example === '' ? undefined : column.example)),
  );
  example.font = { italic: true, color: { argb: 'FF86868B' } };
  example.getCell(1).note = 'Example row: delete it or leave it; it is ignored while unchanged.';

  for (const [index, column] of spec.columns.entries()) {
    const col = index + 1;
    const values = await listValues(column, ctx);
    if (values && values.length > 0) {
      lists.getColumn(col).values = ['', ...values];
      const letter = lists.getColumn(col).letter;
      const formula = `_lists!$${letter}$2:$${letter}$${values.length + 1}`;
      for (let row = 2; row <= SAMPLE_ROWS; row++) {
        data.getCell(row, col).dataValidation = {
          type: 'list',
          allowBlank: !column.required,
          formulae: [formula],
          showErrorMessage: column.type !== 'text',
          errorTitle: column.header,
          error: 'Pick a value from the list.',
        };
      }
    }
    if (column.type === 'date') data.getColumn(col).numFmt = 'yyyy-mm-dd';
  }

  guide.columns = [
    { header: 'Column', width: 24 },
    { header: 'Required', width: 10 },
    { header: 'Type', width: 10 },
    { header: 'Notes', width: 70 },
  ];
  guide.getRow(1).font = { bold: true };
  guide.addRow([
    spec.title,
    '',
    '',
    `Version ${spec.version}. Fill the "${sheetNameOf(spec)}" sheet; do not rename the headers.`,
  ]);
  for (const column of spec.columns) {
    guide.addRow([column.header, column.required ? 'Yes' : 'No', column.type, column.note ?? '']);
  }

  const meta = workbook.addWorksheet(SPEC_SHEET, { state: 'veryHidden' });
  for (const row of metaRows(spec, 'template', ctx.now)) meta.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function exportValue(
  column: ColumnDef,
  value: CellValue,
  reveal: boolean,
): string | number | boolean | Date | null {
  if (value === undefined || value === null || value === '') return null;
  if (column.sensitive && !reveal) return maskForExport(String(value));
  if (typeof value === 'bigint') {
    // Money: paise to a rupee string; never through floating point.
    const negative = value < 0n;
    const abs = negative ? -value : value;
    return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
  }
  if (column.type === 'date' && typeof value === 'string')
    return new Date(`${value}T00:00:00.000Z`);
  if (column.type === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return neutralizeCell(value);
  return value;
}

export interface ExportOptions {
  /** Whether the caller may see sensitive columns unmasked (from the spec's reveal permission). */
  reveal: boolean;
}

/**
 * Streams an export of the spec's records to `out` (row by row, so large sheets do not sit in
 * memory). Same layout as the template, so the file can be edited and imported again.
 */
export async function writeExport(
  spec: ImportSpec,
  ctx: ImportContext,
  out: Writable,
  options: ExportOptions,
): Promise<{ rows: number }> {
  const rows = await spec.exportRows(ctx);
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: out,
    useStyles: true,
    useSharedStrings: false,
  });
  workbook.creator = 'SolarHR';
  const data = workbook.addWorksheet(sheetNameOf(spec), {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  data.columns = spec.columns.map((column) => ({
    header: column.header,
    key: column.key,
    width: Math.max(14, column.header.length + 4),
  }));
  const header = data.getRow(1);
  header.font = { bold: true };
  header.commit();
  for (const row of rows) {
    const values = spec.columns.map((column) =>
      exportValue(column, row[column.key], options.reveal),
    );
    const written = data.addRow(values);
    for (const [index, column] of spec.columns.entries()) {
      if (column.type === 'date') written.getCell(index + 1).numFmt = 'yyyy-mm-dd';
    }
    written.commit();
  }
  data.commit();
  const meta = workbook.addWorksheet(SPEC_SHEET, { state: 'veryHidden' });
  for (const row of metaRows(spec, 'export', ctx.now)) meta.addRow(row).commit();
  meta.commit();
  await workbook.commit();
  return { rows: rows.length };
}

export async function exportToBuffer(
  spec: ImportSpec,
  ctx: ImportContext,
  options: ExportOptions,
): Promise<{ bytes: Buffer; rows: number }> {
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<void>((resolve, reject) => {
    sink.on('end', resolve);
    sink.on('error', reject);
  });
  const { rows } = await writeExport(spec, ctx, sink, options);
  await finished;
  return { bytes: Buffer.concat(chunks), rows };
}

/** The uploaded data with every problem marked: red cells, notes, and an Issues column. */
export async function buildAnnotatedWorkbook(
  spec: ImportSpec,
  table: RawTable,
  issues: RowIssue[],
  now: Date,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SolarHR';
  const sheet = workbook.addWorksheet(sheetNameOf(spec), {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const columns = [...table.headers.keys()].sort((a, b) => a - b);
  const issuesColumn = (columns.at(-1) ?? 0) + 1;
  const headerRow = sheet.getRow(1);
  for (const column of columns) headerRow.getCell(column).value = table.headers.get(column)!;
  headerRow.getCell(issuesColumn).value = ISSUES_HEADER;
  headerRow.font = { bold: true };
  sheet.getColumn(issuesColumn).width = 60;

  const headerToKey = new Map(
    spec.columns.map((column) => [column.header.toLowerCase(), column.key]),
  );
  const columnOfKey = new Map<string, number>();
  for (const column of columns) {
    const key = headerToKey.get(table.headers.get(column)!.toLowerCase());
    if (key) columnOfKey.set(key, column);
  }
  const byRow = new Map<number, RowIssue[]>();
  for (const issue of issues) byRow.set(issue.row, [...(byRow.get(issue.row) ?? []), issue]);

  for (const row of table.rows) {
    const target = sheet.getRow(row.rowNumber);
    for (const [column, cell] of row.cells) {
      if (cell.kind === 'value') {
        // Anything that would be a formula stays text: the annotated file is never executable.
        target.getCell(column).value =
          typeof cell.value === 'string' ? neutralizeCell(cell.value) : cell.value;
      } else if (cell.kind === 'formula') {
        // The formula is kept as escaped text: visible to the user, never executable, and still
        // refused if the file is uploaded again unchanged.
        target.getCell(column).value = `'=${cell.formula}`;
      }
    }
    const rowIssues = byRow.get(row.rowNumber) ?? [];
    for (const issue of rowIssues) {
      const column = issue.column ? columnOfKey.get(issue.column) : undefined;
      if (!column) continue;
      const cell = target.getCell(column);
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: issue.severity === 'error' ? ERROR_FILL : WARNING_FILL },
      };
      cell.note = issue.message;
    }
    if (rowIssues.length > 0) {
      target.getCell(issuesColumn).value = rowIssues
        .map(
          (issue) =>
            `${issue.severity === 'error' ? 'Error' : 'Warning'}${issue.column ? ` (${issue.column})` : ''}: ${issue.message}`,
        )
        .join(' | ');
    }
  }
  const fileIssues = byRow.get(0) ?? [];
  if (fileIssues.length > 0) {
    const notes = workbook.addWorksheet('File issues');
    notes.addRow(['Severity', 'Message']).font = { bold: true };
    for (const issue of fileIssues) notes.addRow([issue.severity, issue.message]);
  }
  const meta = workbook.addWorksheet(SPEC_SHEET, { state: 'veryHidden' });
  for (const row of metaRows(spec, 'annotated', now)) meta.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
