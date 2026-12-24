import { and, desc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDailyRecords,
  auditLog,
  legalEntities,
  payrollPayslips,
  people,
} from '@solarhr/db';
import { approveRequest, proposeBrandingChange } from '@solarhr/core';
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
import { layoutInForce, proposeLayout } from './document-layouts';
import { runOutputsSweep } from './outputs';
import { fullPayslip, openPayslip, readPayslipFile, regeneratePayslip } from './payslips';
import { exportRegister } from './register';
import { pdfText } from './pdf-text';
import { boxedExample, columnsExample, type PayslipLayout } from './pure';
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
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
// The PDF reader splits small type into single letters, so text is compared without its spaces:
// a word is found however it was drawn, and a number is not missed for being drawn in pieces.
const squash = (text: string) => text.replace(/\s+/g, '');

/** Each of the words, in this order, somewhere on the page. */
function inOrder(text: string, words: string[]) {
  let at = 0;
  for (const word of words) {
    const found = text.indexOf(squash(word), at);
    expect(found, `"${word}" after position ${at}`).toBeGreaterThanOrEqual(0);
    at = found + squash(word).length;
  }
}

describe.skipIf(!gate.available)('a company’s own layouts (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  const renderer = createChromiumPdfRenderer();
  const db = () => t.client.db;
  const sweep = () => runOutputsSweep(db(), { deps: { renderer, store: store.store } });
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
    return squash((await pdfText(bytes)).join(''));
  };
  const fullPan = () => {
    const salt = [...st.prefix].reduce((a, c) => a + c.charCodeAt(0), 0);
    return `ZZZY${String.fromCharCode(65 + (salt % 26))}8004Q`;
  };
  const propose = async (layout: unknown, document: 'payslip' | 'register') =>
    as(st, st.preparer, (s) =>
      proposeLayout(s, {
        document,
        legalEntityId: null,
        effectiveFrom: '2026-08-01',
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
    await lockAugust(st);

    const staff = async (name: string, roleKey: string) =>
      (await createCompStaff(t, { name, roleKey })).actor();
    const hr = await staff('Hema Branding', 'hr_admin');
    const admin = await staff('Adi Branding', 'admin');
    const sent = await as(st, hr, (s) =>
      proposeBrandingChange(
        s,
        {
          entityId: st.team.fx.entityId,
          logo: { fileName: 'logo.png', mediaType: 'image/png', bytes: PNG },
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

  it('is in force only once a second person approves it', async () => {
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
    expect(text).not.toContain(squash('Net pay'));
    // The row that takes whatever no other row names is there, so nothing can be lost.
    expect(text).toContain(squash('Everything else earned'));
    const [entity] = await db()
      .select({ logo: legalEntities.logoFileKey })
      .from(legalEntities)
      .where(eq(legalEntities.id, st.team.fx.entityId));
    expect(entity!.logo).toBeTruthy();
    expect((await slipRow()).documentLayoutId).toBe((await inForce('payslip')).id);
  });

  it('draws the register in the company’s columns, as PDF and as a spreadsheet', async () => {
    const pdf = await as(st, st.preparer, (s) =>
      exportRegister(s, { runId: st.runs.aug!, format: 'pdf' }, { store: store.store }),
    );
    const text = squash(
      (await pdfText(Buffer.from(await (await fetch(pdf.url)).arrayBuffer()))).join(''),
    );
    expect(text).toContain(squash('Pay sheet for August 2026'));
    expect(text).toContain(squash('All staff'));
    expect(text).toContain(squash('People paid'));
    expect(text).not.toContain(fullPan());
    const excel = await as(st, st.preparer, (s) =>
      exportRegister(s, { runId: st.runs.aug!, format: 'xlsx' }, { store: store.store }),
    );
    expect(excel.fileName).toBe('salary-register-2026-08.xlsx');
  });

  it('reprints the slip as issued after attendance is corrected', async () => {
    const before = await slipText();
    expect(before).toMatch(/Daysattended\d/);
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

    const own = await as(st, st.employees.asha, (s) =>
      fullPayslip(s, { slipId: row.id }, { store: store.store }),
    );
    expect(own.html).toContain(fullPan());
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
    expect(squash((await pdfText(stored)).join(''))).not.toContain(fullPan());
    const refused = await as(st, admin, (s) =>
      fullPayslip(s, { slipId: row.id }, { store: store.store }),
    ).then(
      (copy) => copy.html,
      (error: Error) => error.message,
    );
    expect(refused).toMatch(/^errors\.core\.(accessDenied|notFound)$/);

    const audits = await db()
      .select({ action: auditLog.action, metadata: auditLog.metadata })
      .from(auditLog)
      .where(eq(auditLog.entityId, row.id));
    expect(audits.filter((a) => a.action === 'payroll.payslip.downloaded_in_full')).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain(fullPan());
  });
});
