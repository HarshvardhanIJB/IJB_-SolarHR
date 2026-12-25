import { PDFDocument } from 'pdf-lib';

/**
 * Small valid files for tests. The same text always gives the same bytes: pdf-lib would stamp the
 * clock (to the second) into a compressed stream, and two calls a tick apart then differ in length,
 * which an upload checked against its declared size rightly refuses.
 */
export async function samplePdf(text: string): Promise<Buffer> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setCreationDate(new Date(0));
  pdf.setModificationDate(new Date(0));
  pdf.addPage([595, 842]).drawText(text, { x: 50, y: 760, size: 14 });
  return Buffer.from(await pdf.save());
}

// 1×1 transparent PNG.
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
