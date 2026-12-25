import { afterAll, describe, expect, it } from 'vitest';
import { buildDocumentHtml } from '@solarhr/core/templates';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { frameDistancesMm, textDistancesMm } from '@solarhr/core/testing/pdf';
import { registerBodyHtml, type BuiltRegister } from './registers';

/* Where text sits on a statutory register as the product draws it today (landscape, no database). */
describe('margins of a statutory register (headless Chromium)', () => {
  const renderer = createChromiumPdfRenderer();
  afterAll(() => renderer.close());

  it('keeps the text away from the edges of the page', async () => {
    const headings = Array.from({ length: 14 }, (_, i) => `Heading ${i + 1}`);
    const built = {
      table: {
        title: 'Register of Wages',
        subtitle: 'August 2026',
        headings,
        aligns: headings.map(() => 'left'),
        money: headings.map(() => false),
        rows: Array.from({ length: 12 }, (_, r) => headings.map((_h, c) => `R${r + 1}C${c + 1}`)),
        totals: null,
      },
      template: { verified: true },
      rowCount: 12,
      entityName: 'Demo Helios Energy Pvt Ltd',
      runs: 1,
    } as unknown as BuiltRegister;
    const html = buildDocumentHtml({
      title: 'Register of Wages',
      bodyHtml: registerBodyHtml(built),
      entity: { legalName: 'Demo Helios Energy Pvt Ltd', addressLines: ['1 Test Road'] },
      logoDataUri: null,
      letterheadDataUri: null,
      fontCss: renderer.fontCss,
      page: { size: 'A4', orientation: 'landscape' },
    });
    const pdf = await renderer.render({
      html,
      footerLeft: 'Register of Wages',
      page: { size: 'A4', orientation: 'landscape' },
    });
    const d = await textDistancesMm(pdf);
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
});
