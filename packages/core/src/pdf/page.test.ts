import { afterAll, describe, expect, it } from 'vitest';
import { buildDocumentHtml } from '../templates/layout';
import { createChromiumPdfRenderer, pdfPageOptions } from './chromium';
import { inspectPdf } from './test-utils';

describe('the page the renderer prints on', () => {
  it('calls Chromium exactly as before for the default page', () => {
    expect(pdfPageOptions()).toEqual({ format: 'A4' });
    expect(pdfPageOptions({ size: 'A4', orientation: 'portrait' })).toEqual({ format: 'A4' });
    expect(Object.keys(pdfPageOptions())).toEqual(['format']);
    expect(pdfPageOptions({ orientation: 'landscape' })).toEqual({ format: 'A4', landscape: true });
    expect(pdfPageOptions({ size: 'A3', orientation: 'landscape' })).toEqual({
      format: 'A3',
      landscape: true,
    });
  });
});

describe('the PDF page box (headless Chromium)', () => {
  const renderer = createChromiumPdfRenderer();
  afterAll(() => renderer.close());
  const wide =
    '<table><tr>' +
    Array.from({ length: 14 }, (_, i) => `<th>Heading ${i + 1}</th>`).join('') +
    '</tr></table>';
  const draw = async (page?: Parameters<typeof buildDocumentHtml>[0]['page']) => {
    const html = buildDocumentHtml({
      title: 'Register',
      bodyHtml: wide,
      entity: {
        legalName: 'Demo Helios Engineering Private Limited',
        addressLines: ['1 Test Road'],
      },
      fontCss: renderer.fontCss,
      page,
    });
    const pdf = await renderer.render({ html, footerLeft: 'Register', ...(page ? { page } : {}) });
    const { firstPageSize, pages } = await inspectPdf(pdf);
    return {
      width: Math.round(firstPageSize.width),
      height: Math.round(firstPageSize.height),
      pages,
    };
  };

  it.each([
    ['nothing stated', undefined, 595, 842],
    ['A4 portrait', { size: 'A4', orientation: 'portrait' }, 595, 842],
    ['A4 landscape', { size: 'A4', orientation: 'landscape' }, 842, 595],
    ['A3 portrait', { size: 'A3', orientation: 'portrait' }, 842, 1191],
    ['A3 landscape', { size: 'A3', orientation: 'landscape' }, 1191, 842],
  ] as const)('prints %s on a %i x %i point page', async (_label, page, width, height) => {
    const box = await draw(page);
    // Chromium rounds the paper to a point or so; the shape is what matters.
    expect(Math.abs(box.width - width)).toBeLessThanOrEqual(2);
    expect(Math.abs(box.height - height)).toBeLessThanOrEqual(2);
  });
});
