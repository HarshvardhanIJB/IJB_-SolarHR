import { afterAll, describe, expect, it } from 'vitest';
import { buildDocumentHtml } from '../templates/layout';
import {
  createChromiumPdfRenderer,
  PageFrameError,
  pdfFrame,
  pdfMargin,
  pdfPageOptions,
} from './chromium';
import { inspectPdf, textDistancesMm } from './test-utils';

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

describe('the margins and the running header and footer', () => {
  const number = 'Page <span class="pageNumber"></span> of <span class="totalPages"></span>';
  const letter = { top: '16mm', right: '18mm', bottom: '24mm', left: '18mm' };

  it('are exactly as before with nothing stated, whether or not a page is given', () => {
    for (const page of [undefined, {}, { size: 'A3', orientation: 'landscape' } as const]) {
      const frame = pdfFrame({ footerLeft: 'Register', page });
      expect(Object.keys(frame)).toEqual(['headerTemplate', 'footerTemplate', 'margin']);
      expect(frame.headerTemplate).toBe('<div></div>');
      expect(frame.footerTemplate).toContain(`<span>Register</span><span>${number}</span></div>`);
      expect(frame.margin).toEqual(letter);
    }
  });

  it('take stated margins, and header lines with the page number under them', () => {
    const frame = pdfFrame({
      footerLeft: 'Muster',
      page: { marginMm: { top: 18, right: 8, bottom: 14, left: 8 } },
      header: { right: ['Doc No: <1>', 'Rev No: 2'] },
    });
    expect(frame.margin).toEqual({ top: '18mm', right: '8mm', bottom: '14mm', left: '8mm' });
    expect(frame.headerTemplate).toContain(
      `<span>Doc No: &lt;1&gt;</span><span>Rev No: 2</span><span>${number}</span></div>`,
    );
    expect(frame.footerTemplate).toContain('<span>Muster</span><span></span></div>');
  });
});

describe('what a margin must hold for the running lines', () => {
  const margins = (top: number, bottom: number) => ({
    marginMm: { top, right: 8, bottom, left: 8 },
  });

  it('draws the foot only where the bottom margin can hold it 10 mm from the edge', () => {
    expect(pdfFrame({ footerLeft: 'X', page: margins(16, 24) }).footerTemplate).toContain(
      '<span>X</span>',
    );
    expect(pdfFrame({ footerLeft: 'X', page: margins(16, 14) }).footerTemplate).toContain(
      '<span>X</span>',
    );
    expect(pdfFrame({ footerLeft: 'X', page: margins(16, 12) }).footerTemplate).toBe('<div></div>');
    const bleed = pdfFrame({ footerLeft: 'X', page: margins(0, 0) });
    expect(bleed.footerTemplate).toBe('<div></div>');
    expect(bleed.headerTemplate).toBe('<div></div>');
  });

  it('refuses a request for page numbers on a page whose bottom margin cannot hold them', () => {
    expect(() => pdfFrame({ page: margins(16, 14), pageNumbers: true })).not.toThrow();
    expect(() => pdfFrame({ page: margins(16, 12), pageNumbers: true })).toThrow(PageFrameError);
    expect(() => pdfFrame({ page: margins(0, 0), pageNumbers: true })).toThrow(PageFrameError);
    // Not asked for: the foot line is simply left out where it does not fit.
    expect(() => pdfFrame({ page: margins(0, 0), pageNumbers: false })).not.toThrow();
    expect(() => pdfFrame({ page: margins(0, 0) })).not.toThrow();
  });

  it('refuses header lines the top margin cannot hold, instead of dropping them', () => {
    const header = { right: ['Doc No: 1', 'Rev No: 2'] };
    // The muster's 18 mm holds two lines and the page number; 12 mm does not.
    expect(() => pdfFrame({ page: margins(18, 14), header })).not.toThrow();
    expect(() => pdfFrame({ page: margins(12, 14), header })).toThrow(PageFrameError);
    expect(() => pdfFrame({ page: margins(0, 0), header })).toThrow(PageFrameError);
  });
});

describe('the margins the renderer hands to Chromium', () => {
  it('are the old call for the default, and follow what a page states', () => {
    expect(pdfMargin()).toEqual({ top: '16mm', right: '18mm', bottom: '24mm', left: '18mm' });
    expect(pdfMargin({ marginMm: { top: 5, right: 6, bottom: 7, left: 8 } })).toEqual({
      top: '5mm',
      right: '6mm',
      bottom: '7mm',
      left: '8mm',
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

  it('keeps the text inside the margins a page states, and to the edge only when they are zero', async () => {
    const drawText = async (page: Parameters<typeof buildDocumentHtml>[0]['page']) => {
      const text = '<p>' + 'A line of text that fills the width of the page. '.repeat(40) + '</p>';
      const html = buildDocumentHtml({
        title: 'Margins',
        bodyHtml: text,
        entity: {
          legalName: 'Demo Helios Engineering Private Limited',
          addressLines: ['1 Test Road'],
        },
        fontCss: renderer.fontCss,
        page,
      });
      return textDistancesMm(await renderer.render({ html, footerLeft: 'Margins', page }));
    };
    const stated = await drawText({ marginMm: { top: 30, right: 25, bottom: 30, left: 35 } });
    expect(stated.leftMm).toBeGreaterThanOrEqual(34);
    expect(stated.leftMm).toBeLessThan(40);
    expect(stated.rightMm).toBeGreaterThanOrEqual(24);
    expect(stated.topMm).toBeGreaterThanOrEqual(29);
    const standard = await drawText(undefined);
    expect(standard.leftMm).toBeGreaterThanOrEqual(17);
    expect(standard.leftMm).toBeLessThan(21);
    expect(standard.topMm).toBeGreaterThanOrEqual(15);
    const bleed = await drawText({ marginMm: { top: 0, right: 0, bottom: 0, left: 0 } });
    expect(bleed.leftMm).toBeLessThan(2);
    expect(bleed.topMm).toBeLessThan(2);
  });
});
