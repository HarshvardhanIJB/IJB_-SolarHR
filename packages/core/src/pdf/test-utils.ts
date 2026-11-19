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
