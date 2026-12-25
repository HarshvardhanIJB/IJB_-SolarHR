import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { buildDocumentHtml } from '@solarhr/core/templates';
import { afterAll, describe, expect, it } from 'vitest';
import { pdfPages } from './pdf-text';
import {
  boxedExample,
  columnsExample,
  paperOf,
  printPlan,
  registerTable,
  registerTableHtml,
  samplePeople,
  previewLines,
  type RegisterLayout,
} from './pure';

/*
 * A register as it prints, with a long name and a seven-figure amount: nothing may run off the
 * sheet and no word may break, on one A3 sheet or carried onto A4 sheets.
 */

const NAME = 'Venkataraghavan Subramaniam-Chandrasekharan';

describe('a printed register with a long name and large figures', () => {
  const renderer = createChromiumPdfRenderer();
  afterAll(() => renderer.close());

  const payslip = boxedExample();
  const lines = previewLines(payslip).map((l) =>
    l.code === 'earning.basic' ? { ...l, amount: 123_456_700n } : l,
  );
  const people = samplePeople(lines).map((p, i) => (i === 0 ? { ...p, name: NAME } : p));

  it.each([
    ['one A3 sheet', { page: 'A3', fit: 'one_sheet' }, 1191],
    ['A4 sheets', { page: 'A4', fit: 'split' }, 842],
  ] as const)('keeps on the paper over %s', async (_label, paper, width) => {
    const layout: RegisterLayout = { ...columnsExample(), ...paper };
    const table = registerTable(layout, payslip, people, '2026-10-01');
    const plan = printPlan(table);
    const page = paperOf(table);
    const pdf = await renderer.render({
      html: buildDocumentHtml({
        title: table.title,
        bodyHtml: registerTableHtml(table),
        entity: { legalName: 'Sample Works Private Limited', addressLines: ['1 Sample Road'] },
        fontCss: renderer.fontCss,
        frame: 'logo_name',
        page,
      }),
      page,
    });
    const pages = await pdfPages(pdf);
    for (const sheet of pages) {
      expect(Math.abs(sheet.width - width)).toBeLessThanOrEqual(2);
      // Inside the paper with room for its right margin.
      expect(sheet.right).toBeLessThanOrEqual(sheet.width - 45);
    }
    const printed = pages.flatMap((p) => p.lines);
    for (const word of ['Venkataraghavan', 'Chandrasekharan', '12,34,567'])
      expect(
        printed.some((l) => l.includes(word)),
        `"${word}" whole on a line`,
      ).toBe(true);
    expect(plan.tooSmall).toBeNull();
    expect(plan.sheets.length > 1).toBe(paper.fit === 'split');
  });
});
