import { and, desc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDailyRecords,
  auditLog,
  leaveTypes,
  legalEntities,
  payrollDocumentLayouts,
  payrollPayslips,
  people,
} from '@solarhr/db';
import {
  approveRequest,
  proposeBrandingChange,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { payrollRunNow, payrollRunToday } from '@solarhr/module-payroll-run';
import { postLedgerEntry } from '@solarhr/module-leave';
import { proposeIdentifier } from '@solarhr/module-people';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LAYOUT_ENTITY } from './constants';
import { previewFrame } from './layout-screen';
import {
  layoutInForce,
  listLayoutVersions,
  pendingLayouts,
  proposeLayout,
  requireReadableEntity,
} from './document-layouts';
import { runOutputsSweep } from './outputs';
import { fullPayslip, openPayslip, readPayslipFile, regeneratePayslip } from './payslips';
import { exportRegister, reprintRegister } from './register';
import { pdfImages, pdfPages, pdfText, testPng } from './pdf-text';
import ExcelJS from 'exceljs';
import {
  boxedExample,
  columnsExample,
  defaultLayout,
  MIN_TYPE_PT,
  type PayslipLayout,
  type RegisterLayout,
} from './pure';
import {
  addDebitAccount,
  as,
  decide,
  lockAugust,
  pinClocks,
  seedPayrollOutputsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * A company's own papers on a locked month: the logo and the layouts are proposed by one person
 * and approved by another, the slip and the register are drawn in them (read back from the PDF),
 * identifiers stay masked until a second person approves printing them, and the standard layout
 * applies to whoever has set nothing.
 */

const gate = await databaseTestGate();
// Two pictures of shapes of their own (3 to 1 and 8 to 1), so each can be told apart in a PDF.
const LOGO = testPng(120, 40);
const LETTERHEAD = testPng(640, 80);
const flat = (text: string) => text.replace(/\s+/g, ' ');

/** Each of the words, in this order, somewhere on the page. */
function inOrder(text: string, words: string[]) {
  let at = 0;
  for (const word of words) {
    const found = text.indexOf(word, at);
    expect(found, `"${word}" after position ${at}`).toBeGreaterThanOrEqual(0);
    at = found + word.length;
  }
}

describe.skipIf(!gate.available)('a company’s own layouts (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  const renderer = createChromiumPdfRenderer();
  const db = () => t.client.db;
  // Every page handed to the renderer, as it was handed.
  const drawn: Parameters<typeof renderer.render>[0][] = [];
  const spy = {
    fontCss: renderer.fontCss,
    render: (input: Parameters<typeof renderer.render>[0]) => {
      drawn.push(input);
      return renderer.render(input);
    },
  };
  const sweep = () => runOutputsSweep(db(), { deps: { renderer: spy, store: store.store } });
  /** Whether a full PAN was in any page handed to the renderer: every stored file comes from one. */
  const fullPanDrawn = () => drawn.some((d) => d.html.includes(fullPan()));
  const slipRow = async () => {
    const [row] = await db()
      .select()
      .from(payrollPayslips)
      .where(
        and(
          eq(payrollPayslips.runId, st.runs.aug!),
          eq(payrollPayslips.personId, st.team.fx.persons.asha),
        ),
      );
    return row!;
  };
  const slipText = async () => {
    const row = await slipRow();
    const bytes = await as(st, st.employees.asha, (s) =>
      readPayslipFile(s, { slipId: row.id }, { store: store.store }),
    );
    return flat((await pdfText(bytes)).join(' '));
  };
  /**
   * The first page's one picture is the one asked for: the logo small in the top left corner, or
   * the letterhead across the top. "Top" and "left" allow for the margins the page prints with.
   */
  const expectTop = async (bytes: Uint8Array, what: 'logo' | 'letterhead') => {
    const [first] = await pdfImages(bytes);
    expect(first!.images).toHaveLength(1);
    const [image] = first!.images;
    expect(image!.top).toBeLessThan(90);
    expect(image!.width / image!.height).toBeCloseTo(what === 'logo' ? 3 : 8, 0);
    if (what === 'logo') {
      expect(image!.left).toBeLessThan(90);
      expect(image!.width).toBeLessThan(first!.width / 4);
    } else expect(image!.width).toBeGreaterThan(first!.width * 0.75);
  };
  const slipBytes = async () => {
    const row = await slipRow();
    return as(st, st.employees.asha, (s) =>
      readPayslipFile(s, { slipId: row.id }, { store: store.store }),
    );
  };
  const fetched = async (url: string) => Buffer.from(await (await fetch(url)).arrayBuffer());
  /** One page, and no text of the document's within 10 mm of an edge. */
  const expectOnePage = async (bytes: Uint8Array, what: string) => {
    const pages = await pdfPages(bytes);
    expect(pages, `${what}: pages`).toHaveLength(1);
    const { clear } = pages[0]!;
    for (const side of ['left', 'right', 'top', 'bottom'] as const)
      expect(clear[side], `${what}: ${side} ${JSON.stringify(clear)}`).toBeGreaterThanOrEqual(10);
  };
  const fullPan = () => {
    const salt = [...st.prefix].reduce((a, c) => a + c.charCodeAt(0), 0);
    return `ZZZY${String.fromCharCode(65 + (salt % 26))}8004Q`;
  };
  const propose = async (
    layout: unknown,
    document: 'payslip' | 'register',
    over: { from?: string; entity?: string } = {},
  ) =>
    as(st, st.preparer, (s) =>
      proposeLayout(s, {
        document,
        legalEntityId: over.entity ?? null,
        effectiveFrom: over.from ?? '2026-08-01',
        layout,
      }),
    );
  const inForce = (document: 'payslip' | 'register') =>
    as(st, st.preparer, (s) => layoutInForce(s, document, st.team.fx.entityId, '2026-08-31'));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedPayrollOutputsForTest(t);
    st = await startStory(t, { prefix: 'WPL' });
    await db()
      .update(people)
      .set({ userId: st.employees.asha.userId })
      .where(eq(people.id, st.team.fx.persons.asha));
    await addDebitAccount(st);
    // Before the month is locked, what an employee would expect to see on their first company slip:
    // a PF number, leave brought into the month and two days of it taken.
    const asha = st.team.fx.persons.asha;
    const uan = await as(st, st.team.hr, (s) =>
      proposeIdentifier(s, asha, {
        kind: 'uan',
        value: '100000009004',
        effectiveFrom: '2026-01-01',
      }),
    );
    await as(st, st.approver, (s) => approveRequest(s, uan.approvalRequestId));
    const [earned] = await db()
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(and(eq(leaveTypes.orgId, t.orgId), eq(leaveTypes.code, 'EL')));
    // As the leave module writes them: an opening balance, and a debit dated on the day of leave.
    await withScope(db(), systemActor(t.orgId), async (s) => {
      for (const entry of [
        { kind: 'opening', sourceType: 'opening', milliDays: 12_000, effectiveOn: '2026-07-01' },
        { kind: 'debit', sourceType: 'request', milliDays: -2_000, effectiveOn: '2026-08-18' },
      ] as const)
        await postLedgerEntry(s, {
          ...entry,
          personId: asha,
          leaveTypeId: earned!.id,
          idempotencyKey: `layouts-test:${entry.kind}`,
          explanation: [{ code: 'test_entry', params: {}, versionIds: [] }],
          legalEntityId: st.team.fx.entityId,
          departmentId: st.team.fx.departmentId,
          createdBy: null,
        });
    });

    const staff = async (name: string, roleKey: string) =>
      (await createCompStaff(t, { name, roleKey })).actor();
    const hr = await staff('Hema Branding', 'hr_admin');
    const admin = await staff('Adi Branding', 'admin');
    const sent = await as(st, hr, (s) =>
      proposeBrandingChange(
        s,
        {
          entityId: st.team.fx.entityId,
          logo: { fileName: 'logo.png', mediaType: 'image/png', bytes: LOGO },
          letterhead: { fileName: 'letterhead.png', mediaType: 'image/png', bytes: LETTERHEAD },
        },
        { store: store.store },
      ),
    );
    await as(st, admin, (s) =>
      approveRequest(s, sent.approvalRequestId, { comment: null }, { now: st.clock }),
    );
  }, 600_000);
  afterAll(async () => {
    pinClocks(null);
    await renderer.close();
    await store?.cleanup();
    await t?.drop();
  });

  it('is in force only once a second person approves it', { timeout: 180_000 }, async () => {
    const payslip = await propose(boxedExample(), 'payslip');
    const register = await propose(columnsExample(), 'register');
    expect((await inForce('payslip')).id).toBeNull();
    const [request] = await db()
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, LAYOUT_ENTITY),
          eq(approvalRequests.entityId, payslip.id),
        ),
      )
      .orderBy(desc(approvalRequests.createdAt));
    await expect(
      as(st, st.preparer, (s) => approveRequest(s, request!.id, { comment: null })),
    ).rejects.toThrow();
    await decide(st, st.approver, LAYOUT_ENTITY, payslip.id);
    await decide(st, st.approver, LAYOUT_ENTITY, register.id);
    expect((await inForce('payslip')).id).toBe(payslip.id);
    expect((await inForce('register')).id).toBe(register.id);
    // August is locked now, with both approved: its register is issued in them.
    await lockAugust(st);
  });

  it('draws the slip in the company’s fields, rows and order, identifiers masked', async () => {
    expect(await sweep()).toMatchObject({ generated: 1, failed: 0, slips: 6 });
    const text = await slipText();
    inOrder(text, [
      'SALARY SLIP, August 2026',
      'Staff details',
      'Name',
      'Company',
      'Staff code',
      'Calendar days',
      '31',
      'Days attended',
      'Tax number (PAN)',
      'Basic pay',
      'Provident fund',
      'Housing',
      'Earned (A)',
      'Taken (B)',
      'In hand (A less B)',
      'Amount in words:',
      'Rupees Only',
      'Leave brought in',
      'Leave carried out',
    ]);
    expect(text).not.toContain(fullPan());
    expect(fullPanDrawn()).toBe(false);
    expect(text).not.toContain('Net pay');
    // The employee's own figures, not blanks: the PF number masked, and the month's leave.
    expect(text).toContain('XXXXXXXX9004');
    expect(text).not.toContain('100000009004');
    // Brought in, earned, used, casual, used, days off, used, carried out.
    expect(text).toContain('Leave carried out 12 12 2 0 0 0 0 10');
    // The row that takes whatever no other row names is there, so nothing can be lost.
    expect(text).toContain('Everything else earned');
    const [entity] = await db()
      .select({ logo: legalEntities.logoFileKey })
      .from(legalEntities)
      .where(eq(legalEntities.id, st.team.fx.entityId));
    expect(entity!.logo).toBeTruthy();
    expect((await slipRow()).documentLayoutId).toBe((await inForce('payslip')).id);
    // The layout asks for the logo: the letterhead image on file is not drawn.
    await expectTop(await slipBytes(), 'logo');
    // Every company slip of the run is one page.
    const slips = await db()
      .select()
      .from(payrollPayslips)
      .where(eq(payrollPayslips.runId, st.runs.aug!));
    expect(slips).toHaveLength(6);
    for (const slip of slips) {
      const bytes = await as(st, st.preparer, (s) =>
        readPayslipFile(s, { slipId: slip.id }, { store: store.store }),
      );
      await expectOnePage(bytes, 'company payslip');
    }
  });

  it('shows on screen the very page the stored slip was drawn from', async () => {
    const row = await slipRow();
    const view = await as(st, st.employees.asha, (s) =>
      openPayslip(s, { slipId: row.id }, { store: store.store }),
    );
    const body = (html: string) => html.slice(html.indexOf('<body>'), html.indexOf('</body>'));
    const printed = drawn.find((d) => body(d.html) === body(view.paper!));
    expect(printed, 'the screen’s page is one the renderer was handed').toBeDefined();
    expect(view.paper).toContain('Staff details');
    expect(view.paper).not.toContain(fullPan());
  });

  it('draws the register in the company’s columns, as PDF and as a spreadsheet', async () => {
    const pdf = await as(st, st.preparer, (s) =>
      exportRegister(s, { runId: st.runs.aug!, format: 'pdf' }, { store: store.store }),
    );
    // The renderer and the page it is handed both say the paper: one sheet of A3 on its side.
    const register = drawn.filter((d) => d.html.includes('class="sr"')).at(-1)!;
    expect(register.page).toEqual({ size: 'A3', orientation: 'landscape' });
    expect(register.html).toContain('@page { size: A3 landscape; margin: 16mm 18mm 24mm 18mm; }');
    expect(register.html.match(/<table class="sheet"/g)).toHaveLength(1);
    await expectTop(await fetched(pdf.url), 'logo');
    const pages = await pdfPages(await fetched(pdf.url));
    for (const page of pages) {
      // A3 on its side, in points, to Chromium's rounding.
      expect(Math.abs(page.width - 1191)).toBeLessThanOrEqual(2);
      expect(Math.abs(page.height - 842)).toBeLessThanOrEqual(2);
      // Nothing runs off the sheet: the right margin (18 mm) is left.
      expect(page.right).toBeLessThanOrEqual(page.width - 45);
    }
    // One A3 sheet, with its margins, at a type size no smaller than the floor.
    await expectOnePage(await fetched(pdf.url), 'register');
    const size = Number(/\.sr \{ font-size: ([\d.]+)pt/.exec(register.html)![1]);
    expect(size).toBeGreaterThanOrEqual(MIN_TYPE_PT);
    console.info(`[layouts] the company register fits one A3 sheet at ${size} pt`);
    const lines = pages.flatMap((page) => page.lines);
    // Each word whole on one line: a column squeezed too narrow would break it.
    for (const word of [
      'Pay sheet for August 2026',
      'All staff',
      'People paid',
      'Code',
      'Name',
      'Role',
      'Technician',
      'Attended',
      'Gratuity',
      'WPL004',
    ])
      expect(
        lines.some((line) => line.includes(word)),
        `"${word}" whole on a line`,
      ).toBe(true);
    expect(fullPanDrawn()).toBe(false);
    const excel = await as(st, st.preparer, (s) =>
      exportRegister(s, { runId: st.runs.aug!, format: 'xlsx' }, { store: store.store }),
    );
    expect(excel.fileName).toBe('salary-register-2026-08.xlsx');

    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await fetched(excel.url)) as never);
    const sheet = book.getWorksheet('Register')!;
    const textOf = (row: number, column: number) => {
      const value = sheet.getRow(row).getCell(column).value;
      return value === null || value === undefined ? '' : String(value);
    };
    const all = Array.from({ length: sheet.rowCount }, (_, i) => i + 1);
    const rowOf = (first: string) => all.find((n) => textOf(n, 1) === first)!;
    // The logo at the top, then the name, the month and the days in it.
    expect(sheet.getImages()).toHaveLength(1);
    expect(sheet.getImages()[0]!.range.tl.nativeRow).toBe(0);
    const [entity] = await db()
      .select({ name: legalEntities.legalName })
      .from(legalEntities)
      .where(eq(legalEntities.id, st.team.fx.entityId));
    const name = rowOf(entity!.name);
    expect(textOf(name + 1, 1)).toBe('Pay sheet for August 2026');
    expect(textOf(name + 2, 1)).toMatch(/31$/);
    // The headings in the layout's order, under them a row a person, then the totals.
    const table = columnsExample();
    const headings = name + 4;
    const labels = (sheet.getRow(headings).values as unknown[]).slice(1).map(String);
    expect(labels).toEqual(
      expect.arrayContaining(['Code', 'Name', 'Role', 'Attended', 'Gratuity set aside']),
    );
    expect(labels.indexOf('Code')).toBeLessThan(labels.indexOf('Name'));
    const totals = all.find((n) => n > headings && textOf(n, 1) === table.totalsLabel)!;
    const people = all.filter((n) => n > headings && n < totals);
    // Seven on the run, the held one included: the register lists them all, though six have slips.
    expect(people).toHaveLength(7);
    expect(sheet.getRow(totals).getCell(1).font?.bold).toBe(true);
    // A money column (net pay) adds up to its total, to the paisa.
    const net = labels.indexOf('In hand') + 1;
    expect(net).toBeGreaterThan(0);
    const paise = (text: string) => BigInt(text.replace('.', ''));
    expect(paise(textOf(totals, net))).toBe(
      people.reduce((sum, n) => sum + paise(textOf(n, net)), 0n),
    );
    // The groups the PDF shades are filled here too, and no other column.
    const filled = labels.map(
      (_, i) => (sheet.getRow(headings).getCell(i + 1).fill as { pattern?: string })?.pattern,
    );
    expect(filled.filter((p) => p === 'solid').length).toBeGreaterThan(0);
    expect(filled.filter((p) => p !== 'solid').length).toBeGreaterThan(0);
    // What is blank is said under the table, not left to be guessed.
    expect(all.some((n) => textOf(n, 1).startsWith('Blank: the product does not hold'))).toBe(true);
    // The summary box under the table: each label, with its figure beside it.
    for (const item of table.summary) {
      const row = rowOf(item.label);
      expect(row, item.label).toBeGreaterThan(totals);
      // The figure sits after the label. Insurance has no source yet, so its place is blank.
      if (item.label === 'Insurance') expect(textOf(row, 4)).toBe('');
      else expect(textOf(row, 4), `a figure beside ${item.label}`).toMatch(/^\d/);
    }
  });

  it('carries the register onto A4 sheets, and refuses one sheet it cannot be read on', async () => {
    const onA4: RegisterLayout = { ...columnsExample(), page: 'A4', fit: 'split' };
    await expect(propose({ ...onA4, fit: 'one_sheet' }, 'register')).rejects.toThrow(
      'errors.payrollOutputs.layoutTooWide',
    );
    const { id } = await propose(onA4, 'register');
    await decide(st, st.approver, LAYOUT_ENTITY, id);
    // Approved after August was locked: the register as issued is not drawn again.
    const before = drawn.filter((d) => d.html.includes('class="sr"')).length;
    await sweep();
    expect(drawn.filter((d) => d.html.includes('class="sr"'))).toHaveLength(before);
    const issued = await as(st, st.preparer, (s) =>
      exportRegister(s, { runId: st.runs.aug!, format: 'pdf' }, { store: store.store }),
    );
    expect(Math.abs((await pdfPages(await fetched(issued.url)))[0]!.width - 1191)).toBeLessThan(3);
    // Asked for, it is drawn in today's layout and says on its face that it is a reprint.
    const reprint = await as(st, st.preparer, (s) =>
      reprintRegister(s, { runId: st.runs.aug! }, { store: store.store }),
    );
    expect(reprint.html).toContain('It is not the register as issued.');
    console.info(
      `[layouts] register after a later layout: not redrawn; reprint says "${/Reprint, drawn on [^<]*/.exec(reprint.html)![0]}"`,
    );
    expect(reprint.html).toContain('@page { size: A4 landscape; margin: 16mm 18mm 24mm 18mm; }');
    const sheets = reprint.html.match(/<table class="sheet"/g)!.length;
    expect(sheets).toBeGreaterThan(1);
    // The mark heads every sheet and the summary, so no page passes for the register as issued.
    expect(reprint.html.match(/<th class="mark"/g)!.length).toBe(sheets + 1);
    const pages = await pdfPages(
      await renderer.render({ html: reprint.html, page: { size: 'A4', orientation: 'landscape' } }),
    );
    for (const page of pages) {
      // A4 on its side: Chromium's page is 842.9 by 595.9 points, within a point of ISO's.
      expect(Math.abs(page.width - 842)).toBeLessThanOrEqual(2);
      expect(Math.abs(page.height - 595)).toBeLessThanOrEqual(2);
      expect(page.right).toBeLessThanOrEqual(page.width - 45);
    }
    // Whose row it is, on every sheet, each word whole.
    const lines = pages.flatMap((page) => page.lines);
    expect(lines.filter((line) => line.includes('Code') && line.includes('Name'))).toHaveLength(
      sheets,
    );
    // Every printed page says it is a reprint, the last one included.
    for (const page of [...pages, pages.at(-1)!])
      expect(page.lines.join(' ')).toContain('Reprint: not the register as issued.');
  });

  it('prints the letterhead on the register and the slip where their layouts ask for it', async () => {
    const register = await propose(
      { ...columnsExample(), frame: 'letterhead' } satisfies RegisterLayout,
      'register',
    );
    await decide(st, st.approver, LAYOUT_ENTITY, register.id);
    const payslip = await propose(
      { ...boxedExample(), frame: 'letterhead' } satisfies PayslipLayout,
      'payslip',
    );
    await decide(st, st.approver, LAYOUT_ENTITY, payslip.id);
    const row = await slipRow();
    await as(st, st.preparer, (s) => regeneratePayslip(s, { slipId: row.id }));
    await sweep();
    const reprint = await as(st, st.preparer, (s) =>
      reprintRegister(s, { runId: st.runs.aug! }, { store: store.store }),
    );
    await expectTop(
      await renderer.render({
        html: reprint.html,
        page: { size: 'A3', orientation: 'landscape' },
      }),
      'letterhead',
    );
    await expectTop(await slipBytes(), 'letterhead');
  });

  it('prints the margins and running lines a layout states', async () => {
    const { id } = await propose(
      {
        ...boxedExample(),
        marginMm: { top: 25, right: 25, bottom: 25, left: 25 },
        pageLines: ['Doc. no. HR-01', 'Rev. 2'],
      } satisfies PayslipLayout,
      'payslip',
    );
    await decide(st, st.approver, LAYOUT_ENTITY, id);
    const row = await slipRow();
    await as(st, st.preparer, (s) => regeneratePayslip(s, { slipId: row.id }));
    await sweep();
    const [page] = await pdfPages(await slipBytes());
    expect(page!.clear.left).toBeGreaterThanOrEqual(24);
    expect(page!.clear.right).toBeGreaterThanOrEqual(24);
    // The running lines sit in the top margin, the page number under them.
    const text = page!.lines.join(' | ');
    for (const words of ['Doc. no. HR-01', 'Rev. 2', 'Page 1 of 1']) expect(text).toContain(words);
    // The screen shows the same lines and keeps the same margins.
    const view = await as(st, st.employees.asha, (s) =>
      openPayslip(s, { slipId: row.id }, { store: store.store }),
    );
    expect(view.paper).toContain('Doc. no. HR-01<br>Rev. 2');
    expect(view.paper).toContain('padding:25mm 25mm 25mm 25mm');
  });

  it('reprints the slip as issued after attendance is corrected', async () => {
    const before = await slipText();
    expect(before).toMatch(/Days attended \d/);
    const changed = await db()
      .update(attendanceDailyRecords)
      .set({ status: 'absent' })
      .where(
        and(
          eq(attendanceDailyRecords.personId, st.team.fx.persons.asha),
          eq(attendanceDailyRecords.status, 'present'),
        ),
      )
      .returning({ id: attendanceDailyRecords.id });
    expect(changed.length).toBeGreaterThan(0);
    const row = await slipRow();
    await db()
      .update(payrollPayslips)
      .set({ layoutVersion: 0 })
      .where(eq(payrollPayslips.id, row.id));
    await as(st, st.preparer, (s) => regeneratePayslip(s, { slipId: row.id }));
    expect((await sweep()).rendered).toBe(1);
    expect(await slipText()).toBe(before);
  });

  it('keeps the stored copy masked and draws full numbers only on request', async () => {
    const row = await slipRow();
    // Nothing to draw in full until a second person approves printing something.
    await expect(
      as(st, st.employees.asha, (s) => fullPayslip(s, { slipId: row.id }, { store: store.store })),
    ).rejects.toThrow('errors.payrollOutputs.nothingInFull');
    const layout: PayslipLayout = { ...boxedExample(), fullIdentifiers: ['pan'] };
    const { id } = await propose(layout, 'payslip');
    await decide(st, st.approver, LAYOUT_ENTITY, id);
    await as(st, st.preparer, (s) => regeneratePayslip(s, { slipId: row.id }));
    expect((await sweep()).rendered).toBe(1);
    expect(await slipText()).not.toContain(fullPan());
    expect(fullPanDrawn()).toBe(false);

    const own = await as(st, st.employees.asha, (s) =>
      fullPayslip(s, { slipId: row.id }, { store: store.store }),
    );
    expect(own.html).toContain(fullPan());
    // Set in the PDF's typeface, and plain about what on it is today's.
    expect(own.html).toContain("font-family: 'Inter'");
    expect(own.html).toContain('the logo and company address shown are today’s');
    const payroll = await as(st, st.preparer, (s) =>
      fullPayslip(s, { slipId: row.id }, { store: store.store }),
    );
    expect(payroll.html).toContain(fullPan());

    // The system administrator may open the payslip and its file, but holds no reveal right.
    const admin = await (await createCompStaff(t, { name: 'Ari Files', roleKey: 'admin' })).actor();
    const view = await as(st, admin, (s) => openPayslip(s, { slipId: row.id }));
    expect(view.fullCopy).toBe(false);
    const stored = await as(st, admin, (s) =>
      readPayslipFile(s, { slipId: row.id }, { store: store.store }),
    );
    expect(flat((await pdfText(stored)).join(' '))).not.toContain(fullPan());
    expect(fullPanDrawn()).toBe(false);
    const refused = await as(st, admin, (s) =>
      fullPayslip(s, { slipId: row.id }, { store: store.store }),
    ).then(
      (copy) => copy.html,
      (error: Error) => error.message,
    );
    expect(refused).toMatch(/^errors\.core\.(accessDenied|notFound)$/);

    const inFull = async () =>
      (
        await db()
          .select({
            action: auditLog.action,
            actor: auditLog.actorUserId,
            metadata: auditLog.metadata,
          })
          .from(auditLog)
          .where(eq(auditLog.entityId, row.id))
      ).filter((a) => a.action === 'payroll.payslip.downloaded_in_full');
    // Each opening is an entry that says who opened it and whose it is.
    const whose = st.team.fx.persons.asha;
    const opened = await inFull();
    expect(opened.map((a) => a.actor).sort()).toEqual(
      [st.employees.asha.userId, st.preparer.userId].sort(),
    );
    expect(opened.map((a) => (a.metadata as { personId?: string }).personId)).toEqual([
      whose,
      whose,
    ]);
    expect(JSON.stringify(opened)).not.toContain(fullPan());

    // The page is the paper the stored file was drawn as: a later layout does not change it
    // until the file is drawn again.
    const renamed: PayslipLayout = { ...layout, title: 'A LATER HEADING' };
    const next = await propose(renamed, 'payslip');
    await decide(st, st.approver, LAYOUT_ENTITY, next.id);
    const still = await as(st, st.employees.asha, (s) =>
      fullPayslip(s, { slipId: row.id }, { store: store.store }),
    );
    expect(still.html).not.toContain('A LATER HEADING');
    expect(still.title).toBe(own.title);
    expect(still.html).toContain(fullPan());
    expect(await inFull()).toHaveLength(3);

    // Turning the setting off takes effect at once, on the old file too.
    const off = await propose({ ...renamed, fullIdentifiers: [] }, 'payslip');
    await decide(st, st.approver, LAYOUT_ENTITY, off.id);
    await expect(
      as(st, st.employees.asha, (s) => fullPayslip(s, { slipId: row.id }, { store: store.store })),
    ).rejects.toThrow('errors.payrollOutputs.nothingInFull');
  });

  it('follows the newest decision covering the entity for identifiers, whatever the month', async () => {
    const row = await slipRow();
    const own = () =>
      as(st, st.employees.asha, (s) => fullPayslip(s, { slipId: row.id }, { store: store.store }));
    const today = await as(st, st.preparer, (s) => payrollRunToday(s, payrollRunNow()));
    const approve = async (fullIdentifiers: 'pan'[], over: { from?: string; entity?: string }) => {
      const { id } = await propose({ ...boxedExample(), fullIdentifiers }, 'payslip', over);
      const [request] = await db()
        .select({ title: approvalRequests.title })
        .from(approvalRequests)
        .where(eq(approvalRequests.entityId, id));
      await decide(st, st.approver, LAYOUT_ENTITY, id);
      return request!.title;
    };

    // On for the slip's own months, then off from today: the August slip follows today's answer.
    await approve(['pan'], {});
    expect((await own()).html).toContain(fullPan());
    await approve([], { from: today });
    await expect(own()).rejects.toThrow('errors.payrollOutputs.nothingInFull');
    // The old slip, opened after the setting was switched off: masked on screen and in the file.
    const opened = await as(st, st.employees.asha, (s) =>
      openPayslip(s, { slipId: row.id }, { store: store.store }),
    );
    const file = await slipText();
    expect(opened.paper).not.toContain(fullPan());
    expect(file).not.toContain(fullPan());
    console.info(
      `[layouts] August slip after "off": full copy refused; screen shows PAN ${/X{4,}\d{3}[A-Z]/.exec(opened.paper!)![0]}, file ${/X{4,}\d{3}[A-Z]/.exec(file)![0]}`,
    );

    // An entity's own "on" does not outlive a later company-wide "off".
    await approve(['pan'], { entity: st.team.fx.entityId });
    expect((await own()).html).toContain(fullPan());
    // The approver is told, since the entity has a layout of its own.
    expect(await approve([], { from: today })).toBe(
      'Change the payslip layout, ending full pan for entities with a layout of their own',
    );
    await expect(own()).rejects.toThrow('errors.payrollOutputs.nothingInFull');

    // And a later company-wide "on" does not widen an entity whose own layout prints none.
    await approve([], { entity: st.team.fx.entityId });
    await approve(['pan'], {});
    await expect(own()).rejects.toThrow('errors.payrollOutputs.nothingInFull');
    expect(fullPanDrawn()).toBe(false);
  });

  it('shows a reader limited to one entity no other entity’s layouts', async () => {
    const other = await (
      await createCompStaff(t, {
        name: 'Lila Elsewhere',
        roleKey: 'payroll',
        scope: { entity: 'DHE' },
      })
    ).actor();
    const versions = (actor: Actor) =>
      as(st, actor, (s) =>
        listLayoutVersions(s, { document: 'payslip', legalEntityId: st.team.fx.entityId }),
      );
    expect((await versions(st.preparer)).length).toBeGreaterThan(0);
    expect(await versions(other)).toEqual([]);
    await propose(boxedExample(), 'payslip', { entity: st.team.fx.entityId });
    const waiting = async (actor: Actor) =>
      (await as(st, actor, (s) => pendingLayouts(s))).filter(
        (w) => w.legalEntityId === st.team.fx.entityId,
      );
    expect(await waiting(st.preparer)).toHaveLength(1);
    expect(await waiting(other)).toEqual([]);
    await expect(
      as(st, other, (s) => requireReadableEntity(s, st.team.fx.entityId)),
    ).rejects.toThrow();

    // With no entity chosen, a preview carries the reader's own, not whichever comes first.
    const own = await (
      await createCompStaff(t, {
        name: 'Tara Teamwide',
        roleKey: 'payroll',
        scope: { entity: st.prefix },
      })
    ).actor();
    const [team] = await db()
      .select({ name: legalEntities.legalName })
      .from(legalEntities)
      .where(eq(legalEntities.id, st.team.fx.entityId));
    const headed = async (actor: Actor) =>
      (await as(st, actor, (s) => previewFrame(s, null, store.store))).entity.legalName;
    expect(await headed(own)).toBe(team!.name);
    expect(await headed(other)).not.toBe(team!.name);
  });

  it('marks a reprint of the standard register on every page too', async () => {
    // August's register was issued in the company's columns; the standard one now applies.
    const { id } = await propose(defaultLayout('register'), 'register');
    await decide(st, st.approver, LAYOUT_ENTITY, id);
    const reprint = await as(st, st.preparer, (s) =>
      reprintRegister(s, { runId: st.runs.aug! }, { store: store.store }),
    );
    expect(reprint.html).not.toContain('<table class="sheet"');
    // In the header of both tables, which repeats on each page, and once at the end.
    expect(
      reprint.html.match(/<thead><tr><th colspan="\d">Reprint: not the register/g),
    ).toHaveLength(2);
    const pages = await pdfPages(await renderer.render({ html: reprint.html }));
    for (const page of [...pages, pages.at(-1)!])
      expect(page.lines.join(' ')).toContain('Reprint: not the register as issued.');
  });

  it('keeps a decision as it was made: who decided, and when, cannot be rewritten', async () => {
    const [row] = await db()
      .select()
      .from(payrollDocumentLayouts)
      .where(eq(payrollDocumentLayouts.status, 'approved'))
      .limit(1);
    for (const change of [
      { decidedBy: st.preparer.userId! },
      { decidedAt: new Date('2020-01-01') },
      { status: 'rejected' },
      { note: 'Said afterwards' },
      { createdAt: new Date('2020-01-01') },
    ]) {
      const said = await db()
        .update(payrollDocumentLayouts)
        .set(change)
        .where(eq(payrollDocumentLayouts.id, row!.id))
        .then(
          () => 'NOT REFUSED',
          (e: Error & { cause?: { message?: string } }) => `${e.message} ${e.cause?.message}`,
        );
      expect(said, JSON.stringify(change)).toMatch(/stays decided|cannot be edited/);
    }
    // And a proposal cannot arrive with its decision already made.
    const arrived = await db()
      .insert(payrollDocumentLayouts)
      .values({
        orgId: t.orgId,
        document: 'payslip',
        legalEntityId: null,
        effectiveFrom: '2026-08-01',
        layout: {},
        createdBy: st.preparer.userId!,
        decidedAt: new Date(),
      })
      .then(
        () => 'NOT REFUSED',
        (e: Error & { cause?: { message?: string } }) => `${e.message} ${e.cause?.message}`,
      );
    expect(arrived).toMatch(/proposed, then decided/);
  });
});
