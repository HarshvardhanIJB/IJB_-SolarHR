import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** Test helper: page count, page size, text and image count of a PDF (read with pdf.js). */
export async function inspectPdf(bytes: Uint8Array): Promise<{
  pages: number;
  text: string;
  pageTexts: string[];
  firstPageSize: { width: number; height: number };
  images: number;
}> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pageTexts: string[] = [];
  let images = 0;
  let size = { width: 0, height: 0 };
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    if (number === 1) {
      const view = page.getViewport({ scale: 1 });
      size = { width: view.width, height: view.height };
    }
    const content = await page.getTextContent();
    pageTexts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
    const operators = await page.getOperatorList();
    images += operators.fnArray.filter(
      (fn) => fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject,
    ).length;
  }
  const pages = pdf.numPages;
  await task.destroy();
  return { pages, text: pageTexts.join('\n'), pageTexts, firstPageSize: size, images };
}

const MM = 72 / 25.4;

/**
 * Test helper: where text sits on the first page, as the distance in millimetres from each edge to
 * the nearest text (page box read from the PDF; text read with pdf.js). `bottomMm` includes the
 * footer line.
 */
export async function textDistancesMm(bytes: Uint8Array): Promise<{
  leftMm: number;
  rightMm: number;
  topMm: number;
  bottomMm: number;
  items: number;
}> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const page = await pdf.getPage(1);
  const { width, height } = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  let left = width;
  let right = width;
  let top = height;
  let bottom = height;
  let items = 0;
  for (const item of content.items) {
    if (!('str' in item) || item.str.trim() === '') continue;
    const [, , , , x, y] = item.transform as number[];
    items += 1;
    left = Math.min(left, x!);
    right = Math.min(right, width - (x! + item.width));
    top = Math.min(top, height - (y! + item.height));
    bottom = Math.min(bottom, y!);
  }
  await task.destroy();
  const mm = (points: number) => Math.round((points / MM) * 10) / 10;
  return { leftMm: mm(left), rightMm: mm(right), topMm: mm(top), bottomMm: mm(bottom), items };
}

/**
 * Test helper: where the running lines sit on the first page, as the distance from the paper's
 * edge (millimetres) to the lowest footer glyph, to the top of the header lines, and from each
 * side to where the footer starts and ends. Text whose baseline lies inside the bottom margin is
 * the footer; text whose top lies inside the top margin is the header.
 */
export async function frameDistancesMm(
  bytes: Uint8Array,
  margins: { top: number; bottom: number },
): Promise<{
  footer: { bottomMm: number; leftMm: number; rightMm: number; items: number } | null;
  header: { topMm: number; rightMm: number; items: number } | null;
}> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const page = await pdf.getPage(1);
  const { width, height } = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const foot = { bottom: height, left: width, right: width, items: 0 };
  const head = { top: height, right: width, items: 0 };
  for (const item of content.items) {
    if (!('str' in item) || item.str.trim() === '') continue;
    const [, , , , x, y] = item.transform as number[];
    const toTop = height - (y! + item.height);
    if (y! < margins.bottom * MM - item.height) {
      // Glyph bottoms sit a little under the baseline: allow a fifth of the height for descenders.
      foot.bottom = Math.min(foot.bottom, y! - item.height * 0.2);
      foot.left = Math.min(foot.left, x!);
      foot.right = Math.min(foot.right, width - (x! + item.width));
      foot.items += 1;
    } else if (toTop < margins.top * MM) {
      head.top = Math.min(head.top, toTop);
      head.right = Math.min(head.right, width - (x! + item.width));
      head.items += 1;
    }
  }
  await task.destroy();
  const mm = (points: number) => Math.round((points / MM) * 10) / 10;
  return {
    footer: foot.items
      ? {
          bottomMm: mm(foot.bottom),
          leftMm: mm(foot.left),
          rightMm: mm(foot.right),
          items: foot.items,
        }
      : null,
    header: head.items ? { topMm: mm(head.top), rightMm: mm(head.right), items: head.items } : null,
  };
}
