import ExcelJS from 'exceljs';
import { neutralizeCell } from '@solarhr/core/excel';
import type { LetterEntity } from '@solarhr/core/templates';
import { cellText, type RegisterTable, type TableCell } from './pure';

/*
 * A company's own register as a spreadsheet: the logo or letterhead, the legal name, the title and
 * the days, the columns with the groups the PDF shades, the totals row and the summary box. Written
 * here because core's export is a plain sheet made to be imported again. Its two rules hold: money
 * is exact rupee text made from paise, and no text can turn into a formula.
 */

export interface WorkbookHead {
  letter: LetterEntity;
  /** `data:image/png;base64,…` or the JPEG form; null where the entity has none. */
  logo: string | null;
  letterhead: string | null;
}

const SHADE: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8E8ED' } };
const RULE: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FF555555' } };
const BOX: Partial<ExcelJS.Borders> = { top: RULE, left: RULE, bottom: RULE, right: RULE };
const LOGO_PX = 44;
const LETTERHEAD_PX = 640;

/** A picture's size from its own header, so it is drawn in its own shape. */
function sizeOf(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47)
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  // JPEG: walk the segments to the frame header, which holds the size.
  for (let at = 2; at + 9 < bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

function picture(dataUri: string) {
  const [, type, data] = /^data:image\/(png|jpeg);base64,(.*)$/.exec(dataUri) ?? [];
  if (!data) return null;
  const bytes = Buffer.from(data, 'base64');
  const size = sizeOf(bytes);
  return size && size.width && size.height
    ? { base64: dataUri, extension: type as 'png' | 'jpeg', ...size }
    : null;
}

const rupees = (paise: bigint) => {
  const abs = paise < 0n ? -paise : paise;
  return `${paise < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
};

const written = (cell: TableCell, decimals: 0 | 2): string | null => {
  if (cell.kind === 'money') return cell.value === null ? null : rupees(cell.value);
  return neutralizeCell(cellText(cell, decimals)) || null;
};

export async function companyWorkbook(table: RegisterTable, head: WorkbookHead): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SolarHR';
  const sheet = workbook.addWorksheet('Register', {
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });
  // ExcelJS's types name only some paper numbers: 8 is A3 and 9 is A4.
  Object.assign(sheet.pageSetup, { paperSize: table.paper.page === 'A3' ? 8 : 9 });
  const last = Math.max(table.columns.length, 1);

  const line = (value: string, font: Partial<ExcelJS.Font> = {}, height?: number) => {
    const row = sheet.addRow([neutralizeCell(value)]);
    if (last > 1) sheet.mergeCells(row.number, 1, row.number, last);
    row.getCell(1).font = font;
    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    if (height) row.height = height;
    return row;
  };
  /** The picture at the top left of a row of its own height (points are three quarters of pixels). */
  const draw = (image: NonNullable<ReturnType<typeof picture>>, width: number, height: number) => {
    const row = sheet.addRow([]);
    row.height = height * 0.75 + 4;
    sheet.addImage(workbook.addImage({ base64: image.base64, extension: image.extension }), {
      tl: { col: 0, row: row.number - 1 },
      ext: { width, height },
    });
  };

  const letterhead = table.frame === 'letterhead' && head.letterhead && picture(head.letterhead);
  if (letterhead)
    draw(letterhead, LETTERHEAD_PX, (LETTERHEAD_PX * letterhead.height) / letterhead.width);
  else {
    const logo = head.logo && picture(head.logo);
    if (logo) draw(logo, (LOGO_PX * logo.width) / logo.height, LOGO_PX);
    line(head.letter.legalName, { bold: true, size: 14 });
    if (table.frame === 'letterhead') line(head.letter.addressLines.join(', '), { size: 9 });
  }
  line(table.title, { bold: true, size: 12 });
  if (table.days) line(table.days);
  sheet.addRow([]);

  const headings = sheet.addRow(table.columns.map((c) => neutralizeCell(c.label)));
  const body = (values: (string | null)[], bold: boolean) => {
    const row = sheet.addRow(values);
    table.columns.forEach((column, i) => {
      const cell = row.getCell(i + 1);
      cell.border = BOX;
      cell.font = { bold };
      cell.alignment = { horizontal: column.kind === 'text' ? 'left' : 'right', vertical: 'top' };
      if (column.shade) cell.fill = SHADE;
    });
    return row;
  };
  table.columns.forEach((column, i) => {
    const cell = headings.getCell(i + 1);
    cell.border = BOX;
    cell.font = { bold: true };
    cell.alignment = { wrapText: true, vertical: 'top' };
    if (column.shade) cell.fill = SHADE;
  });
  for (const cells of table.rows)
    body(
      cells.map((cell, i) => written(cell, table.columns[i]!.decimals)),
      false,
    );
  body(
    table.totals.map((cell, i) => written(cell, table.columns[i]!.decimals)),
    true,
  );
  if (table.closing) sheet.addRow([neutralizeCell(table.closing)]).font = { bold: true };
  // As wide as the longest thing under a heading, the heading itself wrapping.
  table.columns.forEach((column, i) => {
    const lengths = [...table.rows, table.totals].map(
      (cells) => (written(cells[i]!, column.decimals) ?? '').length,
    );
    const word = Math.max(0, ...column.label.split(/\s+/).map((w) => w.length));
    sheet.getColumn(i + 1).width = Math.min(34, Math.max(6, word, ...lengths) + 2);
  });

  if (table.summary.length) {
    sheet.addRow([]);
    // The label runs over the first narrow columns; its figure follows.
    const span = Math.min(3, Math.max(1, last - 1));
    for (const item of table.summary) {
      const row = sheet.addRow([neutralizeCell(item.label)]);
      if (span > 1) sheet.mergeCells(row.number, 1, row.number, span);
      row.getCell(1).border = BOX;
      const figure = row.getCell(span + 1);
      figure.value = written(item.value, item.decimals);
      figure.border = BOX;
      figure.font = { bold: true };
      figure.alignment = { horizontal: 'right' };
    }
  }
  for (const note of table.notes) sheet.addRow([neutralizeCell(note)]);

  sheet.views = [
    {
      state: 'frozen',
      ySplit: headings.number,
      xSplit: table.columns.filter((c) => c.identity).length,
    },
  ];
  sheet.pageSetup.printTitlesRow = `${headings.number}:${headings.number}`;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
