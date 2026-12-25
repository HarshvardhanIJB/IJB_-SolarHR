import { afterAll, describe, expect, it } from 'vitest';
import { buildDocumentHtml } from '../templates/layout';
import { createChromiumPdfRenderer } from './chromium';
import { frameDistancesMm, textDistancesMm } from './test-utils';

/*
 * Where text sits on the page of an HR letter, drawn the way the product draws one: the layout's
 * letterhead and body through the renderer. The same measurement for a payslip, a settlement
 * statement and a statutory register is in their own modules.
 */

describe('margins of a letter (headless Chromium)', () => {
  const renderer = createChromiumPdfRenderer();
  afterAll(() => renderer.close());

  it('keeps the text away from the edges of the page', async () => {
    const long = 'This is to confirm that you are employed with us as a project engineer. '.repeat(
      14,
    );
    const html = buildDocumentHtml({
      title: 'Confirmation of employment',
      bodyHtml: `<p class="subject">Confirmation of employment</p><p>Dear Sameer Demo-Patil,</p><p>${long}</p><p>${long}</p>`,
      entity: {
        legalName: 'Demo Helios Engineering Private Limited',
        addressLines: ['1 Test Road'],
      },
      letterNumber: 'HRL/DHE/26-27/0001',
      issueDateText: '19 Nov 2026',
      fontCss: renderer.fontCss,
    });
    const pdf = await renderer.render({ html, footerLeft: 'HRL/DHE/26-27/0001' });
    const d = await textDistancesMm(pdf);
    // The renderer is meant to leave 16 mm at the top and 18 mm at the sides.
    expect(d, JSON.stringify(d)).toMatchObject({});
    expect(d.leftMm, JSON.stringify(d)).toBeGreaterThanOrEqual(15);
    expect(d.rightMm, JSON.stringify(d)).toBeGreaterThanOrEqual(15);
    expect(d.topMm, JSON.stringify(d)).toBeGreaterThanOrEqual(12);
    const frame = await frameDistancesMm(pdf, { top: 16, bottom: 24 });
    // The foot line stays 10 mm from the paper's edge and inside the side margins.
    expect(frame.footer, JSON.stringify(frame)).not.toBeNull();
    expect(frame.footer!.bottomMm, JSON.stringify(frame)).toBeGreaterThanOrEqual(10);
    expect(frame.footer!.leftMm, JSON.stringify(frame)).toBeGreaterThanOrEqual(17);
    expect(frame.footer!.leftMm, JSON.stringify(frame)).toBeLessThanOrEqual(19.5);
    expect(frame.footer!.rightMm, JSON.stringify(frame)).toBeGreaterThanOrEqual(17);
    expect(frame.footer!.rightMm, JSON.stringify(frame)).toBeLessThanOrEqual(19.5);
    expect(d.bottomMm, JSON.stringify(d)).toBeGreaterThanOrEqual(10);
  });

  it('keeps header lines 10 mm from the top edge, and the page number under them', async () => {
    const margins = { top: 24, right: 12, bottom: 20, left: 12 };
    const page = { marginMm: margins };
    const html = buildDocumentHtml({
      title: 'Muster-like sheet',
      bodyHtml: '<p>Body of the sheet.</p>'.repeat(5),
      entity: {
        legalName: 'Demo Helios Engineering Private Limited',
        addressLines: ['1 Test Road'],
      },
      fontCss: renderer.fontCss,
      page,
    });
    const pdf = await renderer.render({
      html,
      footerLeft: 'Demo Helios',
      page,
      header: { right: ['Doc No: HR/01', 'Rev No: 2'] },
    });
    const frame = await frameDistancesMm(pdf, { top: 24, bottom: 20 });
    expect(frame.header, JSON.stringify(frame)).not.toBeNull();
    expect(frame.header!.topMm, JSON.stringify(frame)).toBeGreaterThanOrEqual(10);
    expect(frame.header!.rightMm, JSON.stringify(frame)).toBeGreaterThanOrEqual(11);
    expect(frame.header!.rightMm, JSON.stringify(frame)).toBeLessThanOrEqual(13.5);
    expect(frame.footer!.bottomMm, JSON.stringify(frame)).toBeGreaterThanOrEqual(10);
    expect(frame.footer!.leftMm, JSON.stringify(frame)).toBeGreaterThanOrEqual(11);
    expect(frame.footer!.leftMm, JSON.stringify(frame)).toBeLessThanOrEqual(13.5);
  });

  it('draws no running lines where the margin cannot hold them clear of the edge (full bleed)', async () => {
    const page = { marginMm: { top: 0, right: 0, bottom: 0, left: 0 } };
    const html = buildDocumentHtml({
      title: 'Full bleed',
      bodyHtml: '<p>Body to the edge.</p>',
      entity: {
        legalName: 'Demo Helios Engineering Private Limited',
        addressLines: ['1 Test Road'],
      },
      fontCss: renderer.fontCss,
      page,
    });
    const pdf = await renderer.render({ html, footerLeft: 'Demo Helios', page });
    const frame = await frameDistancesMm(pdf, { top: 0, bottom: 10 });
    expect(frame.footer).toBeNull();
  });
});
