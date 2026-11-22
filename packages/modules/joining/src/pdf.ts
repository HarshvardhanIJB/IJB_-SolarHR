/*
 * A small PDF of plain text (Helvetica, A4, wrapped lines, several pages) for documents the module
 * makes itself and the core e-signature then signs: the joining report and the short demo policies.
 * Non-Latin characters print as `?` (the standard font has none); the exact text is stored elsewhere.
 */

const PAGE = { width: 595, height: 842, margin: 56 };
const SIZE = 11;
const LEADING = 16;
const TITLE_SIZE = 16;
// Average glyph width of Helvetica per point of size, a little generous so a line never runs off the page.
const AVERAGE_GLYPH = 0.54;

const NOT_PRINTABLE = new RegExp('[^\\x20-\\x7e\\u00a1-\\u00ff]', 'g');
const clean = (text: string) => text.replace(NOT_PRINTABLE, '?').replace(/([\\()])/g, '\\$1');

function wrap(text: string, size: number): string[] {
  const maxChars = Math.floor((PAGE.width - 2 * PAGE.margin) / (size * AVERAGE_GLYPH));
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (paragraph.trim() === '') {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      if (line && `${line} ${word}`.length > maxChars) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) lines.push(line);
  }
  return lines;
}

/** `paragraphs` are separated by a blank line on the page; a paragraph may hold line breaks. */
export function simplePdf(title: string, paragraphs: readonly string[]): Uint8Array {
  const rows: { text: string; size: number; gap: number }[] = [
    ...wrap(title, TITLE_SIZE).map((text) => ({ text, size: TITLE_SIZE, gap: 6 })),
    { text: '', size: SIZE, gap: 0 },
  ];
  for (const paragraph of paragraphs) {
    for (const text of wrap(paragraph, SIZE)) rows.push({ text, size: SIZE, gap: 0 });
    rows.push({ text: '', size: SIZE, gap: 0 });
  }
  const perPage = Math.floor((PAGE.height - 2 * PAGE.margin) / LEADING);
  const pages: (typeof rows)[] = [];
  for (let i = 0; i < rows.length; i += perPage) pages.push(rows.slice(i, i + perPage));
  if (pages.length === 0) pages.push([]);

  // Objects: 1 catalog, 2 pages, 3 regular font, 4 bold font, then a page and its content stream per page.
  const bodies: string[] = [];
  const pageIds = pages.map((_, i) => 5 + i * 2);
  bodies.push('<< /Type /Catalog /Pages 2 0 R >>');
  bodies.push(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`,
  );
  bodies.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  bodies.push(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  );
  pages.forEach((page, index) => {
    let y = PAGE.height - PAGE.margin;
    const ops: string[] = ['BT'];
    for (const row of page) {
      y -= LEADING + row.gap;
      if (row.text) {
        const font = row.size === TITLE_SIZE ? '/F2' : '/F1';
        ops.push(`${font} ${row.size} Tf 1 0 0 1 ${PAGE.margin} ${y} Tm (${clean(row.text)}) Tj`);
      }
    }
    ops.push('ET');
    const stream = ops.join('\n');
    bodies.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageIds[index]! + 1} 0 R >>`,
    );
    bodies.push(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    );
  });

  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets: number[] = [];
  let length = parts[0]!.length;
  bodies.forEach((body, i) => {
    offsets.push(length);
    const chunk = Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`, 'latin1');
    parts.push(chunk);
    length += chunk.length;
  });
  const xref =
    `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
  parts.push(Buffer.from(xref, 'latin1'));
  return new Uint8Array(Buffer.concat(parts));
}
