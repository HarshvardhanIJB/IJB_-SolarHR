import { afterAll, describe, expect, it } from 'vitest';
import { buildDocumentHtml } from '@solarhr/core/templates';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { frameDistancesMm, textDistancesMm } from '@solarhr/core/testing/pdf';
import { TEAM } from './fixtures';
import { assemblePayslip, ytdBefore } from './payslip';
import { payslipBody } from './payslip-html';

/* Where text sits on a payslip as the product draws it today (layout plus renderer, no database). */
describe('margins of a payslip (headless Chromium)', () => {
  const renderer = createChromiumPdfRenderer();
  afterAll(() => renderer.close());

  it('keeps the text away from the edges of the page', async () => {
    const data = assemblePayslip({
      kind: 'regular',
      period: { from: '2026-08-01', to: '2026-08-31' },
      payDate: '2026-08-31',
      employer: {
        name: 'Demo Helios',
        legalName: 'Demo Helios Energy Pvt Ltd',
        addressLines: ['1 Test Road'],
      },
      employee: {
        name: 'Person 2',
        employeeCode: 'C2',
        title: 'Engineer',
        department: 'Projects',
        grade: 'L5',
        location: 'Pune',
        joined: '2026-08-10',
        pan: 'XXXXXX1234',
        uan: null,
      },
      bank: 'Demo Bank ••••0202',
      days: { employed: '22', payable: '21', lossOfPay: '1' },
      lines: TEAM[1]!.lines,
      totals: TEAM[1]!.totals,
      tax: null,
      before: ytdBefore([]),
      unverifiedRules: [],
      releasedFrom: null,
    });
    const html = buildDocumentHtml({
      title: 'Payslip',
      bodyHtml: payslipBody(data),
      entity: { legalName: 'Demo Helios Energy Pvt Ltd', addressLines: ['1 Test Road'] },
      logoDataUri: null,
      letterheadDataUri: null,
      letterNumber: null,
      issueDateText: null,
      fontCss: renderer.fontCss,
    });
    const pdf = await renderer.render({ html, footerLeft: 'Payslip' });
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
