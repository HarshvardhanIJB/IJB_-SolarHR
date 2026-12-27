import { crc32, deflateSync } from 'node:zlib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** Test helper: the text of a PDF, page by page, read with pdf.js. */
export async function pdfText(bytes: Uint8Array): Promise<string[]> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  await task.destroy();
  return pages;
}

/** How far text stays from each edge of a page, in millimetres; `foot` is the renderer's line. */
export interface Clear {
  left: number;
  right: number;
  top: number;
  bottom: number;
  foot: number;
}

/** A page as read back: points, millimetres for `clear`, and `type` in points. */
export interface PdfPage {
  width: number;
  height: number;
  right: number;
  lines: string[];
  clear: Clear;
  type: number;
}

/**
 * Test helper: each page's box in points, how far right its text reaches, and its text line by
 * line, as drawn. A word broken over
 * two lines is in neither, which the joined text of a page would not show.
 */
export async function pdfPages(bytes: Uint8Array): Promise<PdfPage[]> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages: PdfPage[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const [x0, y0, x1, y1] = page.view as [number, number, number, number];
    const items = (await page.getTextContent()).items.flatMap((item) =>
      'str' in item && item.str
        ? [
            {
              text: item.str,
              x: item.transform[4]!,
              y: item.transform[5]!,
              width: item.width,
              height: item.height,
            },
          ]
        : [],
    );
    // Top to bottom, then left to right; items within a point of each other share a line.
    items.sort((a, b) => (Math.abs(a.y - b.y) > 1 ? b.y - a.y : a.x - b.x));
    const lines: string[] = [];
    let at = Number.POSITIVE_INFINITY;
    let end = 0;
    for (const item of items) {
      if (Math.abs(item.y - at) > 1) {
        lines.push(item.text);
        at = item.y;
      } else lines[lines.length - 1] += `${item.x - end > 1 ? ' ' : ''}${item.text}`;
      end = item.x + item.width;
    }
    // Blank spans stay in the lines (they are the spaces) but are not ink: one may stretch across
    // the gap in a footer and past where anything is printed.
    const ink = items.filter((item) => item.text.trim());
    const right = Math.max(0, ...ink.map((item) => item.x + item.width - x0));
    // The renderer's foot line is the lowest on the page; everything else is the document's own.
    const foot = Math.min(...ink.map((item) => item.y));
    const own = ink.filter((item) => item.y - foot > 1);
    const mm = (points: number) => Math.round((points / 72) * 254) / 10;
    const clear = {
      left: mm(Math.min(...ink.map((item) => item.x - x0))),
      right: mm(Math.min(...ink.map((item) => x1 - item.x - item.width))),
      top: mm(Math.min(...ink.map((item) => y1 - item.y - item.height))),
      bottom: mm(Math.min(...own.map((item) => item.y)) - y0),
      foot: mm(foot - y0),
    };
    // The size most of the document's own characters are set in: a register's table type.
    const sizes = new Map<number, number>();
    for (const item of own) {
      const size = Math.round(item.height * 10) / 10;
      sizes.set(size, (sizes.get(size) ?? 0) + item.text.trim().length);
    }
    const type = [...sizes].sort((a, b) => b[1] - a[1])[0]![0];
    pages.push({ width: x1 - x0, height: y1 - y0, right, lines, clear, type });
  }
  await task.destroy();
  return pages;
}

/** Test helper: a plain PNG of a size of its own, so a test can tell one picture from another. */
export function testPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8); // eight bits, truecolour
  // Each row: no filter, then the pixels in two tones so the picture is not one flat colour.
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rows.set((x + y) % 2 ? [255, 106, 0] : [29, 29, 31], y * (1 + width * 3) + 1 + x * 3);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A picture as drawn: points from the page's top left. */
export interface PdfImage {
  left: number;
  top: number;
  width: number;
  height: number;
}

type Matrix = [number, number, number, number, number, number];

const times = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
];

/** Test helper: the pictures of each page and where each is drawn, read from the page's operators. */
export async function pdfImages(
  bytes: Uint8Array,
): Promise<{ width: number; height: number; images: PdfImage[] }[]> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages: { width: number; height: number; images: PdfImage[] }[] = [];
  const painted: number[] = [
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintImageMaskXObject,
  ];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const [x0, y0, x1, y1] = page.view as [number, number, number, number];
    const list = await page.getOperatorList();
    const images: PdfImage[] = [];
    const stack: Matrix[] = [];
    let at: Matrix = [1, 0, 0, 1, 0, 0];
    list.fnArray.forEach((fn, i) => {
      const args = list.argsArray[i] as unknown[] | null;
      if (fn === OPS.save) stack.push(at);
      else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) at = stack.pop() ?? at;
      else if (fn === OPS.transform) at = times(at, Array.from(args as number[]) as Matrix);
      else if (fn === OPS.paintFormXObjectBegin) {
        stack.push(at);
        const inner = args?.[0] as ArrayLike<number> | null | undefined;
        if (inner) at = times(at, Array.from(inner) as Matrix);
      } else if (painted.includes(fn)) {
        // A picture fills the unit square of the space it is painted in.
        const corner = (u: number, v: number) => ({
          x: at[0] * u + at[2] * v + at[4] - x0,
          y: at[1] * u + at[3] * v + at[5],
        });
        const c = [corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1)];
        const left = Math.min(...c.map((point) => point.x));
        const high = Math.max(...c.map((point) => point.y));
        images.push({
          left,
          top: y1 - high,
          width: Math.max(...c.map((point) => point.x)) - left,
          height: high - Math.min(...c.map((point) => point.y)),
        });
      }
    });
    pages.push({ width: x1 - x0, height: y1 - y0, images });
  }
  await task.destroy();
  return pages;
}
