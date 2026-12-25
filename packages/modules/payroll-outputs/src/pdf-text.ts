import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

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

/**
 * Test helper: each page's box in points, how far right its text reaches, and its text line by
 * line, as drawn. A word broken over
 * two lines is in neither, which the joined text of a page would not show.
 */
export async function pdfPages(
  bytes: Uint8Array,
): Promise<{ width: number; height: number; right: number; lines: string[] }[]> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages: { width: number; height: number; right: number; lines: string[] }[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const [x0, y0, x1, y1] = page.view as [number, number, number, number];
    const items = (await page.getTextContent()).items.flatMap((item) =>
      'str' in item && item.str
        ? [{ text: item.str, x: item.transform[4]!, y: item.transform[5]!, width: item.width }]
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
    pages.push({ width: x1 - x0, height: y1 - y0, right, lines });
  }
  await task.destroy();
  return pages;
}
