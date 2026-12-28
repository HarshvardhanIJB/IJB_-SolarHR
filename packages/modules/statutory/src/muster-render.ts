import { pageRule, type PageSpec } from '@solarhr/core/templates';
import type { MusterDocument } from './pure';

/*
 * A built muster as an Excel sheet and as an HTML table for the PDF. Both write the same cells: the
 * header with the document control values on the right, the parameter block, the legend and the grid.
 */

const PER_LEGEND_ROW = 4;
const LEGEND_SPAN = 3;

const controlLines = (doc: MusterDocument): string[] => [
  ...(doc.documentNumber ? [`Doc No: ${doc.documentNumber}`] : []),
  ...(doc.revisionNumber ? [`Rev No: ${doc.revisionNumber}`] : []),
];

export async function musterWorkbook(doc: MusterDocument): Promise<Buffer> {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Muster');
  const width = Math.max(doc.headings.length, PER_LEGEND_ROW * LEGEND_SPAN);
  const merge = (row: number, from: number, to: number) => {
    if (to > from) sheet.mergeCells(row, from, row, to);
  };
  const controls = controlLines(doc);
  const titles = [doc.entityName, ...doc.titleLines];
  for (let i = 0; i < Math.max(titles.length, controls.length); i += 1) {
    const row = sheet.getRow(i + 1);
    if (titles[i] !== undefined) {
      row.getCell(1).value = titles[i]!;
      row.getCell(1).font = { bold: true, size: i === 0 ? 14 : 11 };
      merge(i + 1, 1, width - 3);
    }
    if (controls[i] !== undefined) {
      row.getCell(width - 2).value = controls[i]!;
      row.getCell(width - 2).alignment = { horizontal: 'right' };
      merge(i + 1, width - 2, width);
    }
  }
  let at = Math.max(titles.length, controls.length) + 1;
  if (doc.provisional) {
    const cell = sheet.getRow(at).getCell(1);
    cell.value = doc.provisional;
    cell.font = { bold: true };
    merge(at, 1, width);
    at += 1;
  }
  for (const note of doc.notes ?? []) {
    sheet.getRow(at).getCell(1).value = note;
    merge(at, 1, width);
    at += 1;
  }
  for (const p of doc.parameters) {
    const row = sheet.getRow(at);
    row.getCell(1).value = p.label;
    row.getCell(1).font = { bold: true };
    merge(at, 1, 3);
    row.getCell(4).value = p.value;
    merge(at, 4, 6);
    at += 1;
  }
  if (doc.legend.length > 0) {
    if (doc.legendHeading) {
      sheet.getRow(at).getCell(1).value = doc.legendHeading;
      sheet.getRow(at).getCell(1).font = { bold: true };
      at += 1;
    }
    doc.legend.forEach((entry, i) => {
      const column = (i % PER_LEGEND_ROW) * LEGEND_SPAN + 1;
      const row = at + Math.floor(i / PER_LEGEND_ROW);
      sheet.getRow(row).getCell(column).value = `${entry.code} = ${entry.name}`;
      merge(row, column, column + LEGEND_SPAN - 1);
    });
    at += Math.ceil(doc.legend.length / PER_LEGEND_ROW);
  }
  at += 1;
  const border = { style: 'thin' as const };
  const box = { top: border, left: border, bottom: border, right: border };
  const headingRow = at;
  [doc.headings, ...doc.rows].forEach((cells, r) => {
    const row = sheet.getRow(headingRow + r);
    cells.forEach((value, i) => {
      const cell = row.getCell(i + 1);
      cell.value = value;
      cell.border = box;
      if (r === 0) {
        cell.font = { bold: true };
        cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
      } else if (doc.kinds[i] === 'day') cell.alignment = { horizontal: 'center' };
    });
  });
  doc.kinds.forEach((kind, i) => {
    sheet.getColumn(i + 1).width = i === 0 ? 7 : kind === 'day' ? 7 : kind === 'number' ? 10 : 18;
  });
  sheet.pageSetup = {
    orientation: 'landscape',
    // 8 is A3, 9 is A4 in the file format's paper list.
    paperSize: (doc.paper === 'A3' ? 8 : 9) as 9,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: `${headingRow}:${headingRow}`,
  };
  const escape = (text: string) => text.replace(/&/g, '&&');
  sheet.headerFooter.oddHeader = `&R&8${[...controls.map(escape), 'Page &P of &N'].join('\n')}`;
  return Buffer.from(await book.xlsx.writeBuffer());
}

const esc = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The muster's own margins: narrow, and deeper at the top for the control lines of each page. */
export const MUSTER_MARGIN_MM = { top: 18, right: 8, bottom: 14, left: 8 };

/** The page a muster prints on: stated once, and read by both its HTML's page rule and the renderer call. */
export const musterPage = (doc: Pick<MusterDocument, 'paper'>): PageSpec => ({
  size: doc.paper,
  orientation: 'landscape',
  marginMm: MUSTER_MARGIN_MM,
});
/** Landscape sheets in points, less the margins at each side. */
const PAGE_WIDTH = { A3: 1140, A4: 790 } as const;
/** The width of one character of the 7 pt text, near enough to plan the columns. */
const CHAR = 4.9;

/** How wide a column is printed, so that its words and dates stay whole. */
function columnWidth(doc: MusterDocument, i: number): number {
  if (doc.kinds[i] === 'day') return doc.headings[i]!.length <= 2 ? 18 : 32;
  const longestWord = (text: string) => Math.max(0, ...text.split(/[\s-]+/).map((w) => w.length));
  const heading = longestWord(doc.headings[i]!);
  if (doc.kinds[i] === 'number') return Math.max(26, Math.ceil(heading * CHAR) + 8);
  const cells = Math.max(0, ...doc.rows.map((row) => String(row[i] ?? '').length));
  const characters = Math.max(heading, Math.min(cells, 16));
  return Math.min(90, Math.max(30, Math.ceil(characters * CHAR) + 8));
}

/**
 * The columns of each sheet. A muster is wider than paper, so it is split across sheets, each
 * starting with the columns up to the name again. The date columns stay together on one sheet.
 */
function split(doc: MusterDocument): number[][] {
  const widths = doc.headings.map((_h, i) => columnWidth(doc, i));
  const named = doc.headings.findIndex(
    (_h, i) => doc.kinds[i] === 'text' && doc.rows.some((row) => / /.test(String(row[i] ?? ''))),
  );
  const fixed = Array.from({ length: Math.min(named < 0 ? 1 : named + 1, 4) }, (_, i) => i);
  const room = PAGE_WIDTH[doc.paper] - fixed.reduce((n, i) => n + widths[i]!, 0);
  // Blocks that are not broken up: the dates as one, every other column by itself.
  const blocks: number[][] = [];
  for (let i = fixed.length; i < doc.headings.length; i += 1) {
    const last = blocks.at(-1);
    if (doc.kinds[i] === 'day' && last && doc.kinds[last[0]!] === 'day') last.push(i);
    else blocks.push([i]);
  }
  const sheets: number[][] = [[]];
  let used = 0;
  for (const block of blocks) {
    const width = block.reduce((n, i) => n + widths[i]!, 0);
    // A block wider than a whole sheet (a long cycle on A4) is filled column by column.
    for (const part of width > room ? block.map((i) => [i]) : [block]) {
      const size = part.reduce((n, i) => n + widths[i]!, 0);
      if (used + size > room && sheets.at(-1)!.length > 0) {
        sheets.push([]);
        used = 0;
      }
      sheets.at(-1)!.push(...part);
      used += size;
    }
  }
  return sheets.map((columns) => [...fixed, ...columns]);
}

/**
 * The whole page for the PDF renderer: its own fonts, no letterhead. The document and revision
 * numbers are not in it: the running header (`musterHeaderLines`) prints them on every sheet.
 */
export function musterHtml(doc: MusterDocument, fontCss: string): string {
  const widths = doc.headings.map((_h, i) => columnWidth(doc, i));
  const cell = (tag: 'th' | 'td', value: string | number, i: number) =>
    `<${tag} class="${doc.kinds[i]}">${esc(String(value))}</${tag}>`;
  const sheet = (columns: number[], n: number) =>
    `<table class="grid${n > 0 ? ' next' : ''}" style="width:${columns.reduce((w, i) => w + widths[i]!, 0)}pt"><colgroup>${columns.map((i) => `<col style="width:${widths[i]}pt">`).join('')}</colgroup><thead><tr>${columns.map((i) => cell('th', doc.headings[i]!, i)).join('')}</tr></thead><tbody>${doc.rows.map((row) => `<tr>${columns.map((i) => cell('td', row[i] ?? '', i)).join('')}</tr>`).join('')}</tbody></table>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fontCss}
${pageRule(musterPage(doc))}
body{margin:0;font-family:Inter,-apple-system,'Segoe UI',Arial,sans-serif;font-size:7pt;line-height:1.3;font-variant-numeric:tabular-nums}
table{border-collapse:collapse} h1{font-size:11pt;margin:0} p{margin:2px 0}
.head{width:100%} .head td{vertical-align:top} .params th{text-align:left;padding-right:8px}
.grid{table-layout:fixed;margin-top:6px} .grid.next{break-before:page} thead{display:table-header-group} tr{break-inside:avoid}
.grid th,.grid td{border:0.5px solid;padding:1px 2px;vertical-align:top;overflow-wrap:break-word} .number{text-align:right} .day{text-align:center}</style></head>
<body><table class="head"><tr><td><h1>${esc(doc.entityName)}</h1>${doc.titleLines.map((line) => `<p>${esc(line)}</p>`).join('')}</td></tr></table>
${doc.provisional ? `<p><strong>${esc(doc.provisional)}</strong></p>` : ''}
${(doc.notes ?? []).map((note) => `<p>${esc(note)}</p>`).join('')}
<table class="params">${doc.parameters.map((p) => `<tr><th>${esc(p.label)}</th><td>${esc(p.value)}</td></tr>`).join('')}</table>
<p>${doc.legendHeading ? `<strong>${esc(doc.legendHeading)}</strong> ` : ''}${doc.legend.map((x) => `${esc(x.code)} = ${esc(x.name)}`).join(' · ')}</p>
${split(doc).map(sheet).join('')}</body></html>`;
}

export const musterHeaderLines = controlLines;
