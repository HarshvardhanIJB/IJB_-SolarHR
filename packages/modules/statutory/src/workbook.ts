import type { LayoutColumn, LayoutDefinition, RenderedFile } from './pure';

/*
 * The Excel form of a return file. Cells are written typed (numbers as numbers, identifiers and
 * names as text) and read back by the same layout, so what the file check sees is what the portal
 * would read.
 */

const numeric = (c: LayoutColumn) => c.type === 'amount' || c.type === 'integer';

/** The cell text of an amount as the layout writes it. */
function amountCell(c: LayoutColumn, text: string): number | string {
  if (text === '') return '';
  return Number(text);
}

export async function writeWorkbook(layout: LayoutDefinition, file: RenderedFile): Promise<Buffer> {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(layout.sheetName ?? 'Sheet1');
  if (layout.header) sheet.addRow(layout.columns.map((c) => c.heading));
  for (const row of file.rows) {
    const added = sheet.addRow(
      row.map((text, i) => {
        const c = layout.columns[i]!;
        return numeric(c) ? amountCell(c, text) : text;
      }),
    );
    layout.columns.forEach((c, i) => {
      const cell = added.getCell(i + 1);
      if (c.type === 'amount' && c.unit === 'rupees') cell.numFmt = '0';
      else if (c.type === 'amount') cell.numFmt = '0.00';
      else if (c.type === 'integer') cell.numFmt = '0';
      else cell.numFmt = '@';
    });
  }
  if (file.summary && layout.summary) {
    const control = book.addWorksheet('Control');
    for (const s of layout.summary) control.addRow([s.heading, file.summary[s.key] ?? '']);
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

export interface ReadBack {
  header: string[] | null;
  rows: string[][];
  summary: Record<string, string> | null;
}

/** Reads a return workbook back into cell texts by the layout (amounts written the way the layout writes them). */
export async function readWorkbook(layout: LayoutDefinition, bytes: Buffer): Promise<ReadBack> {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  const sheet = book.worksheets[0];
  const rows: string[][] = [];
  let header: string[] | null = null;
  if (sheet) {
    sheet.eachRow((row, index) => {
      const cells = layout.columns.map((c, i) => {
        const value = row.getCell(i + 1).value;
        if (value === null || value === undefined) return '';
        if (index === 1 && layout.header) return String(value);
        if (typeof value === 'number') {
          if (c.type === 'amount' && c.unit === 'paise' && (c.decimals ?? 2) === 2)
            return value.toFixed(2);
          return String(Math.round(value));
        }
        return String(value);
      });
      if (index === 1 && layout.header) header = cells;
      else rows.push(cells);
    });
  }
  let summary: Record<string, string> | null = null;
  if (layout.summary) {
    const control = book.getWorksheet('Control');
    summary = {};
    if (control)
      layout.summary.forEach((s, i) => {
        const value = control.getRow(i + 1).getCell(2).value;
        summary![s.key] = value === null || value === undefined ? '' : String(value);
      });
  }
  return { header, rows, summary };
}
