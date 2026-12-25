import { afterAll, describe, expect, it } from 'vitest';
import { buildDocumentHtml } from '../templates/layout';
import { createChromiumPdfRenderer } from './chromium';
import { textDistancesMm } from './test-utils';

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
  });
});
