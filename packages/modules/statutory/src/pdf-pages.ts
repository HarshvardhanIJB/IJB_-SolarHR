import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** Test helper: each page's text, and the pieces of text that lie outside the page. */
export async function pdfPages(
  bytes: Uint8Array,
): Promise<{ text: string; outside: string[]; width: number; height: number }[]> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages: { text: string; outside: string[]; width: number; height: number }[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const { width, height } = page.getViewport({ scale: 1 });
    const items = (await page.getTextContent()).items.flatMap((item) =>
      'str' in item && item.str.trim() !== '' ? [item] : [],
    );
    pages.push({
      width,
      height,
      text: items.map((item) => item.str).join(' '),
      outside: items
        .filter((item) => {
          const x = Number(item.transform[4]);
          const y = Number(item.transform[5]);
          return x < 0 || x + item.width > width + 1 || y < 0 || y > height;
        })
        .map((item) => item.str),
    });
  }
  await task.destroy();
  return pages;
}
