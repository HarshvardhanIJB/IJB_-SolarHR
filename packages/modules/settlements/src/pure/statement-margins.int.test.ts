import { afterAll, describe, expect, it } from 'vitest';
import { buildDocumentHtml } from '@solarhr/core/templates';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { frameDistancesMm, textDistancesMm } from '@solarhr/core/testing/pdf';
import { statementBody } from './statement';

/* Where text sits on a settlement statement as the product draws it today (no database). */
describe('margins of a settlement statement (headless Chromium)', () => {
  const renderer = createChromiumPdfRenderer();
  afterAll(() => renderer.close());

  it('keeps the text away from the edges of the page', async () => {
    const html = buildDocumentHtml({
      title: 'Full and final settlement FNF-ABC123',
      bodyHtml: statementBody({
        reference: 'FNF-ABC123 (Sep 2026)',
        name: 'Invented Person',
        employeeCode: 'E-1',
        joiningDate: '2023-04-01',
        lastWorkingDay: '2026-09-18',
        reason: 'Resignation',
        service: '3 years 5 months 18 days',
        notice: '30 of 60 days served',
        earnings: [{ label: 'Basic', amount: 1800000n }],
        deductions: [{ label: 'Notice not served: 30 days', amount: 900000n }],
        held: [],
        gross: 1800000n,
        totalDeductions: 900000n,
        paidNow: 900000n,
        payable: 900000n,
        recoverable: 1200000n,
        net: -300000n,
        paidOn: '2026-09-30',
        notes: [],
      }),
      entity: { legalName: 'Demo Helios Energy Pvt Ltd', addressLines: ['1 Test Road'] },
      logoDataUri: null,
      letterheadDataUri: null,
      letterNumber: 'FNF-ABC123',
      issueDateText: '30 Sep 2026',
      fontCss: renderer.fontCss,
    });
    const pdf = await renderer.render({ html, footerLeft: 'Settlement' });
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
