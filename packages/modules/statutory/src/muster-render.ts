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

export function musterHtml(doc: MusterDocument): string {
  const size = doc.headings.length > 45 ? '5pt' : '6.5pt';
  const cell = (tag: 'th' | 'td', value: string | number, i: number) =>
    `<${tag} class="${doc.kinds[i]}">${esc(String(value))}</${tag}>`;
  return `<style>.mus{font-size:${size}} .mus table{border-collapse:collapse;width:100%}
.mus .grid th,.mus .grid td{border:0.5px solid;padding:1px;overflow-wrap:anywhere} .mus .number{text-align:right} .mus .day{text-align:center}
.mus .head td{vertical-align:top} .mus .control{text-align:right} .mus h1{font-size:11pt;margin:0} .mus p{margin:2px 0} .mus .params{width:auto} .mus .params th{text-align:left;padding-right:8px}</style>
<div class="mus"><table class="head"><tr><td><h1>${esc(doc.entityName)}</h1>${doc.titleLines.map((line) => `<p>${esc(line)}</p>`).join('')}</td><td class="control">${controlLines(doc).map(esc).join('<br>')}</td></tr></table>
${doc.provisional ? `<p><strong>${esc(doc.provisional)}</strong></p>` : ''}
<table class="params">${doc.parameters.map((p) => `<tr><th>${esc(p.label)}</th><td>${esc(p.value)}</td></tr>`).join('')}</table>
<p>${doc.legendHeading ? `<strong>${esc(doc.legendHeading)}</strong> ` : ''}${doc.legend.map((x) => `${esc(x.code)} = ${esc(x.name)}`).join(' · ')}</p>
<table class="grid"><thead><tr>${doc.headings.map((h, i) => cell('th', h, i)).join('')}</tr></thead><tbody>${doc.rows.map((row) => `<tr>${row.map((v, i) => cell('td', v, i)).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export const musterHeaderLines = controlLines;
