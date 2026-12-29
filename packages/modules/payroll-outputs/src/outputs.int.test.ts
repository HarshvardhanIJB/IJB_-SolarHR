import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  legalEntities,
  notifications,
  payrollBankFiles,
  payrollOutputs,
  payrollPayGroups,
  payrollPaymentEvents,
  payrollHolds,
  payrollPayments,
  payrollPayslips,
  payrollRegisterRows,
  payrollRunPeople,
  payrollRuns,
  personBankAccounts,
} from '@solarhr/db';
import { AccessDeniedError, getFieldCipher, NotFoundError, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { fromJson, toJson, type EmployeeResult } from '@solarhr/payroll';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { getRun, runPeopleLocked, runSummary } from '@solarhr/module-payroll-run';
import { proposeBankAccount } from '@solarhr/module-people';
import { approveRequest } from '@solarhr/core';
import {
  addDebitAccount,
  as,
  lockAugust,
  lockSeptember,
  lockSupplementary,
  pinClocks,
  seedPayrollOutputsForTest,
  startStory,
  type Story,
} from './testing';
import { DEMO_DELIMITED_LAYOUT, DEMO_FIXED_LAYOUT } from './demo-layouts';
import { OutputsError, runOutputsSweep } from './outputs';
import { exportRegister, getRegister, loadRegisterPeople } from './register';
// main's default register, verbatim (see that file for how to refresh it).
import * as before from './register.frozen';
import {
  downloadPayslip,
  listRunPayslips,
  myPayslips,
  openPayslip,
  readPayslipFile,
  regeneratePayslip,
} from './payslips';
import {
  downloadBankFile,
  generateBankFiles,
  listBankFiles,
  listLayouts,
  releaseBankFile,
  saveLayout,
} from './bank';
import {
  importPaymentResponse,
  listPayments,
  recordPaymentStatus,
  recordRunPaid,
  settlement,
} from './payments';
import {
  bankLedgerNeeds,
  downloadJournalFile,
  exportJournal,
  exportPaymentVouchers,
  exportSettlementVoucher,
  getJournal,
  getPaymentVouchers,
  journalHistory,
  mappingNeeds,
  saveMapping,
} from './ledger';
import { saveJournalSettings } from './journal-settings';
import { SEAL } from './constants';
import { sealJson, unsealJson } from './context';
import type { RegisterPerson } from './pure';
import { costReport, costReportWorkbook, saveOutputSettings, type CostReportInput } from './cost';
import { pdfPages, pdfText } from './pdf-text';
import { amountInWords, imbalanceOf, readJournalCsv, readTallyVouchers } from './pure';

/*
 * The outputs of a locked run told as one story (August with a joiner, loss of pay, overtime, an
 * approved award and a held person; September with late loss of pay; a supplementary run that
 * releases the held person): the worker makes the register and the payslips; each person sees only
 * their own; the bank file is made by one person and released by another; payments come back paid,
 * returned and re-issued; the journal balances; cost reports match the register. Every date is fixed
 * and the clocks are pinned, so the tests pass at any hour and on any day.
 */

const gate = await databaseTestGate();
const T = (n: bigint | string) => BigInt(n);
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return null;
  } catch (error) {
    return error as { code?: string; message: string; cause?: { message?: string } };
  }
};
const dbRefusal = async (promise: PromiseLike<unknown>) => {
  const e = await refusal(promise);
  return e ? `${e.message} ${e.cause?.message ?? ''}` : 'NOT REFUSED';
};

function golden(name: string, actual: string) {
  const dir = new URL('./__golden__/', import.meta.url);
  const file = new URL(name, dir);
  if (process.env.UPDATE_GOLDEN === 'true') {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, actual);
    return;
  }
  if (!existsSync(file))
    throw new Error(`Golden file ${name} is missing: run with UPDATE_GOLDEN=true`);
  expect(actual).toBe(readFileSync(file, 'utf8'));
}

describe.skipIf(!gate.available)('payroll outputs (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  const renderer = createChromiumPdfRenderer();
  // Every page handed to the renderer, as it was handed.
  const drawn: Parameters<typeof renderer.render>[0][] = [];
  const spy = {
    fontCss: renderer.fontCss,
    render: (input: Parameters<typeof renderer.render>[0]) => {
      drawn.push(input);
      return renderer.render(input);
    },
  };
  const db = () => t.client.db;
  const deps = () => ({ renderer: spy, store: store.store });
  const people = (runId: string) => as(st, st.preparer, (s) => loadRegisterPeople(s, runId));
  const runId = () => st.runs.aug!;
  const slipOf = async (id: string, personKey: 'asha' | 'bala' | 'chetan' | 'director' | 'dev') => {
    const [row] = await db()
      .select()
      .from(payrollPayslips)
      .where(
        and(
          eq(payrollPayslips.runId, id),
          eq(payrollPayslips.personId, st.team.fx.persons[personKey]),
        ),
      );
    return row;
  };
  const sweep = () => runOutputsSweep(db(), { deps: deps() });
  const fetchFile = async (url: string) => Buffer.from(await (await fetch(url)).arrayBuffer());

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedPayrollOutputsForTest(t);
    st = await startStory(t, { prefix: 'WPO' });
    await addDebitAccount(st);
    await lockAugust(st);
  }, 600_000);
  afterAll(async () => {
    pinClocks(null);
    await renderer.close();
    await store?.cleanup();
    await t?.drop();
  });

  // ---------------------------------------------------------------------------------------------
  describe('August: the worker makes the register and the payslips', () => {
    it('queues the run when it is locked, and the worker makes everything for it', async () => {
      const [queued] = await db()
        .select()
        .from(payrollOutputs)
        .where(eq(payrollOutputs.runId, runId()));
      expect(queued!.status).toBe('queued');
      const result = await sweep();
      expect(result).toMatchObject({ generated: 1, failed: 0, slips: 6 });
      const [done] = await db()
        .select()
        .from(payrollOutputs)
        .where(eq(payrollOutputs.runId, runId()));
      expect(done).toMatchObject({ status: 'ready', peopleCount: 7, errorCode: null });
      // Seven people in the run, one held: six slips, all drawn. Nothing is made twice.
      const slips = await db()
        .select()
        .from(payrollPayslips)
        .where(eq(payrollPayslips.runId, runId()));
      expect(slips).toHaveLength(6);
      expect(slips.every((s) => s.status === 'ready' && s.documentId)).toBe(true);
      expect(await slipOf(runId(), 'dev')).toBeUndefined();
      expect(await sweep()).toMatchObject({ generated: 0, slips: 0 });
    });

    it('has register column totals equal to the run totals, to the paisa', async () => {
      const summary = await as(st, st.preparer, (s) => runSummary(s, { runId: runId() }));
      const reg = await as(st, st.preparer, (s) => getRegister(s, { runId: runId() }));
      expect(reg.rows).toHaveLength(7);
      expect(reg.totals).toMatchObject({
        gross: summary.totals.gross,
        deductions: summary.totals.deductions,
        net: summary.totals.net,
        employerContributions: summary.totals.employerContributions,
        employerCost: summary.totals.employerCost,
        payNet: summary.totals.payNet,
        heldNet: summary.totals.heldNet,
      });
      const earnings = reg.columns
        .filter((c) => c.effect === 'earning')
        .reduce((a, c) => a + T(reg.totals.byColumn[c.key]!), 0n);
      const deductions = reg.columns
        .filter((c) => c.effect === 'deduction')
        .reduce((a, c) => a + T(reg.totals.byColumn[c.key]!), 0n);
      expect(earnings).toBe(T(summary.totals.gross));
      expect(deductions).toBe(T(summary.totals.deductions));
      expect(reg.byDepartment.reduce((a, d) => a + T(d.net), 0n)).toBe(T(summary.totals.net));
      expect(reg.rows.map((r) => [r.name, r.state]).filter(([, s]) => s !== 'paid')).toEqual([
        [st.team.fx.names.dev, 'held'],
      ]);
      expect(reg.run.actors.lockedBy).toBeTruthy();
      expect(reg.run.actors.verifiedBy).toBeTruthy();
    });

    it('exports the register as Excel through the kit, with a total row equal to the run', async () => {
      const link = await as(st, st.preparer, (s) =>
        exportRegister(s, { runId: runId(), format: 'xlsx' }, { store: store.store }),
      );
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await fetchFile(link.url)) as never);
      const sheet = book.getWorksheet('Register')!;
      const header = (sheet.getRow(1).values as unknown[]).map(String);
      const netColumn = header.indexOf('Net pay');
      const totalRow = sheet.getRow(sheet.rowCount - 1 + 1 - 1 + 1 - 1);
      void totalRow;
      const rows: string[][] = [];
      sheet.eachRow((row) => rows.push((row.values as unknown[]).map((v) => String(v ?? ''))));
      const total = rows.find((r) => r.includes('Total'))!;
      const summary = await as(st, st.preparer, (s) => runSummary(s, { runId: runId() }));
      const net = T(summary.totals.net);
      expect(total[netColumn]).toBe(`${net / 100n}.${(net % 100n).toString().padStart(2, '0')}`);
      expect(rows.length).toBe(1 + 7 + 1);
      // The register also has a PDF made at lock, with the header naming who locked it.
      const pdf = await as(st, st.preparer, (s) =>
        exportRegister(s, { runId: runId(), format: 'pdf' }, { store: store.store }),
      );
      const text = (await pdfText(await fetchFile(pdf.url))).join(' ');
      expect(text).toContain('Salary register');
      expect(text).toContain('locked by');
    });

    it('draws the default register exactly as before a company could set its own', async () => {
      const view = await as(st, st.preparer, (s) => getRegister(s, { runId: runId() }));
      // The page made at lock: main's body, on the paper it always had.
      const sent = drawn.find((d) => d.html.includes('<div class="reg">'))!;
      expect(sent.html).toContain(before.registerHtml(view));
      expect(sent.page).toBeUndefined();
      // The spreadsheet, cell for cell.
      const link = await as(st, st.preparer, (s) =>
        exportRegister(s, { runId: runId(), format: 'xlsx' }, { store: store.store }),
      );
      const was = await as(st, st.preparer, (s) => before.registerWorkbook(s, view));
      const cells = async (bytes: Buffer) => {
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(bytes as never);
        const rows: unknown[] = [];
        book.getWorksheet('Register')!.eachRow((row) => rows.push(row.values));
        return rows;
      };
      expect(await cells(await fetchFile(link.url))).toEqual(await cells(was.bytes));
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('August: payslips', () => {
    it('shows the employee their own slip: days, one-off lines, tax, bank masked, net in words', async () => {
      const mine = await as(st, st.employees.bala, (s) => myPayslips(s));
      expect(mine).toHaveLength(1);
      const slip = await as(st, st.employees.bala, (s) => openPayslip(s, { slipId: mine[0]!.id }));
      expect(slip.kind).toBe('regular');
      expect(slip.period).toEqual({ from: '2026-08-01', to: '2026-08-31' });
      const labels = [...slip.earnings, ...slip.deductions].map((l) => l.label);
      expect(labels).toEqual(
        expect.arrayContaining(['Basic', 'Spot award', 'Overtime', 'PF (employee)']),
      );
      expect(slip.employerLines.map((l) => l.label)).toEqual(
        expect.arrayContaining(['PF (employer EPF)']),
      );
      expect(T(slip.totals.net)).toBe(T(slip.totals.gross) - T(slip.totals.deductions));
      expect(slip.netInWords).toBe(amountInWords(T(slip.totals.net)));
      expect(slip.bank).toMatch(/^Demo Bank X+\d{4}$/);
      // The product's own layout: the screen draws the slip itself.
      expect(slip.paper).toBeNull();
      expect(slip.tax).not.toBeNull();
      expect(slip.unverifiedRules.length).toBeGreaterThan(0);
      expect(mine[0]).toMatchObject({ month: '2026-08-01', kind: 'regular', net: slip.totals.net });
      // The year to date of the first slip is the slip itself.
      expect(slip.earnings.every((l) => l.ytd === l.amount)).toBe(true);
    });

    it('shows the joiner’s part month and the person with loss of pay', async () => {
      const chetan = (await as(st, st.employees.chetan, (s) => myPayslips(s)))[0]!;
      const joiner = await as(st, st.employees.chetan, (s) =>
        openPayslip(s, { slipId: chetan.id }),
      );
      expect(joiner.days).toEqual({ employed: '22', payable: '22', lossOfPay: '0' });
      const asha = (await as(st, st.employees.asha, (s) => myPayslips(s)))[0]!;
      const lop = await as(st, st.employees.asha, (s) => openPayslip(s, { slipId: asha.id }));
      expect(lop.days).toEqual({ employed: '31', payable: '30', lossOfPay: '1' });
    });

    it('is drawn as an A4 PDF through core’s renderer, with the letterhead from the legal entity', async () => {
      const row = (await slipOf(runId(), 'asha'))!;
      const bytes = await as(st, st.employees.asha, (s) =>
        readPayslipFile(s, { slipId: row.id }, { store: store.store }),
      );
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      const [page] = await pdfText(bytes);
      expect(page).toContain('Payslip');
      expect(page).toContain('Net pay');
      expect(page).toContain('Rupees');
      // The text is one golden file: a changed layout is a visible diff.
      golden('payslip-asha-aug.txt', `${(await pdfText(bytes)).join('\n---\n')}\n`);
    });

    it('puts every standard payslip on one page, clear of the edges', async () => {
      const rows = await db()
        .select()
        .from(payrollPayslips)
        .where(eq(payrollPayslips.runId, runId()));
      expect(rows).toHaveLength(6);
      for (const row of rows) {
        const bytes = await as(st, st.preparer, (s) =>
          readPayslipFile(s, { slipId: row.id }, { store: store.store }),
        );
        const pages = await pdfPages(bytes);
        expect(pages).toHaveLength(1);
        const { clear } = pages[0]!;
        for (const side of ['left', 'right', 'top', 'bottom'] as const)
          expect(clear[side], `${side} ${JSON.stringify(clear)}`).toBeGreaterThanOrEqual(10);
      }
    });

    it('never shows an employee another person’s slip, or a slip at all without the right', async () => {
      const ashaSlip = (await slipOf(runId(), 'asha'))!;
      expect(
        await refusal(as(st, st.employees.bala, (s) => openPayslip(s, { slipId: ashaSlip.id }))),
      ).toBeInstanceOf(NotFoundError);
      expect(
        await refusal(
          as(st, st.employees.bala, (s) =>
            downloadPayslip(s, { slipId: ashaSlip.id }, { store: store.store }),
          ),
        ),
      ).toBeInstanceOf(NotFoundError);
      expect(
        await refusal(as(st, st.employees.bala, (s) => listRunPayslips(s, { runId: runId() }))),
      ).toBeInstanceOf(AccessDeniedError);
      // A manager login without the own-payslip right gets nothing.
      expect(await refusal(as(st, st.team.managers.lead, (s) => myPayslips(s)))).toBeInstanceOf(
        AccessDeniedError,
      );
      expect(
        await refusal(
          as(st, st.team.managers.lead, (s) => openPayslip(s, { slipId: ashaSlip.id })),
        ),
      ).toBeInstanceOf(NotFoundError);
      // Payroll sees the slips of a run by person, without a figure.
      const list = await as(st, st.preparer, (s) => listRunPayslips(s, { runId: runId() }));
      expect(list).toHaveLength(6);
      expect(Object.keys(list[0]!).sort()).toEqual([
        // WP-39: whether the slip is a payment advice (a flag from the run's rows, no figure).
        'afterExit',
        'heldPay',
        'id',
        'kind',
        'layoutCurrent',
        'periodFrom',
        'personId',
        'personName',
        'readyAt',
        'status',
      ]);
      expect(
        await as(st, st.preparer, (s) => openPayslip(s, { slipId: ashaSlip.id })),
      ).toMatchObject({
        id: ashaSlip.id,
      });
    });

    it('audits every open and download, without a figure, and tells the employee in the app', async () => {
      const ashaSlip = (await slipOf(runId(), 'asha'))!;
      const link = await as(st, st.employees.asha, (s) =>
        downloadPayslip(s, { slipId: ashaSlip.id }, { store: store.store }),
      );
      expect(link.fileName).toMatch(/\.pdf$/);
      const entries = await db().select().from(auditLog).where(eq(auditLog.entityId, ashaSlip.id));
      const actions = entries.map((e) => e.action);
      expect(actions).toEqual(
        expect.arrayContaining([
          'payroll.payslip.generated',
          'payroll.payslip.opened',
          'payroll.payslip.downloaded',
        ]),
      );
      const notice = await db()
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, st.employees.asha.userId!),
            eq(notifications.eventKey, 'payroll.payslip.ready'),
          ),
        );
      expect(notice).toHaveLength(1);
      expect(notice[0]!.body).toContain('August 2026');
      expect(notice[0]!.body).not.toMatch(/\d{4,}\.\d{2}/);
    });

    it('is made again only when the layout has changed, and the figures never change', async () => {
      const row = (await slipOf(runId(), 'asha'))!;
      const error = await refusal(
        as(st, st.preparer, (s) => regeneratePayslip(s, { slipId: row.id })),
      );
      expect(error?.message).toBe('errors.payrollOutputs.layoutUnchanged');
      expect(
        await refusal(as(st, st.employees.asha, (s) => regeneratePayslip(s, { slipId: row.id }))),
      ).toBeInstanceOf(AccessDeniedError);
      await db()
        .update(payrollPayslips)
        .set({ layoutVersion: 0 })
        .where(eq(payrollPayslips.id, row.id));
      await as(st, st.preparer, (s) => regeneratePayslip(s, { slipId: row.id }));
      expect((await sweep()).rendered).toBe(1);
      const [after] = await db()
        .select()
        .from(payrollPayslips)
        .where(eq(payrollPayslips.id, row.id));
      expect(after).toMatchObject({ status: 'ready', layoutVersion: 1, dataEnc: row.dataEnc });
      // The database refuses a change to the figures, even for the table owner.
      expect(
        await dbRefusal(
          db().update(payrollPayslips).set({ dataEnc: 'x' }).where(eq(payrollPayslips.id, row.id)),
        ),
      ).toMatch(/cannot be changed/);
      expect(
        await dbRefusal(db().delete(payrollPayslips).where(eq(payrollPayslips.id, row.id))),
      ).toMatch(/never deleted/);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('immutability and the totals check', () => {
    it('refuses to change or remove what a locked run produced', async () => {
      expect(
        await dbRefusal(
          db()
            .update(payrollRegisterRows)
            .set({ state: 'held' })
            .where(eq(payrollRegisterRows.runId, runId())),
        ),
      ).toMatch(/append-only/);
      expect(
        await dbRefusal(
          db().delete(payrollRegisterRows).where(eq(payrollRegisterRows.runId, runId())),
        ),
      ).toMatch(/append-only/);
      expect(
        await dbRefusal(
          as(st, st.preparer, (s) => s.tx.update(payrollRegisterRows).set({ state: 'held' })),
        ),
      ).toMatch(/permission denied|append-only/);
      // Outputs exist only for a locked run.
      const [draft] = await db()
        .execute<{ id: string }>(sql`select id from payroll_runs where status = 'draft' limit 1`)
        .then((r) => r.rows);
      void draft;
    });

    it('does not store a register that disagrees with the run (a tampered row)', async () => {
      const sepId = await lockSeptember(st);
      const cipher = getFieldCipher();
      const [row] = await db()
        .select()
        .from(payrollRunPeople)
        .where(
          and(
            eq(payrollRunPeople.runId, sepId),
            eq(payrollRunPeople.personId, st.team.fx.persons.asha),
          ),
        );
      const purpose = { orgId: t.orgId, purpose: 'payroll_run_people.result' };
      const original = row!.resultEnc!;
      const result = fromJson<EmployeeResult>(await cipher.decrypt(original, purpose));
      const line = result.lines.find((l) => l.code === 'earning.basic')!;
      const tampered = {
        ...result,
        lines: result.lines.map((l) => (l === line ? { ...l, amount: l.amount + 1n } : l)),
      };
      const setResult = (enc: string) =>
        db().transaction(async (tx) => {
          await tx.execute(sql`set local session_replication_role = replica`);
          await tx
            .update(payrollRunPeople)
            .set({ resultEnc: enc })
            .where(eq(payrollRunPeople.id, row!.id));
        });
      await setResult(await cipher.encrypt(toJson(tampered), purpose));
      const failed = await sweep();
      expect(failed.failed).toBe(1);
      const [out] = await db().select().from(payrollOutputs).where(eq(payrollOutputs.runId, sepId));
      expect(out).toMatchObject({ status: 'failed', errorCode: 'TOTALS_MISMATCH' });
      // Nothing of it was written.
      expect(
        await db().select().from(payrollRegisterRows).where(eq(payrollRegisterRows.runId, sepId)),
      ).toHaveLength(0);
      expect(
        await db().select().from(payrollPayslips).where(eq(payrollPayslips.runId, sepId)),
      ).toHaveLength(0);
      // Put the figure back: the same run is made on the next pass.
      await setResult(original);
      await db()
        .update(payrollOutputs)
        .set({ status: 'queued' })
        .where(eq(payrollOutputs.runId, sepId));
      expect(await sweep()).toMatchObject({ generated: 1, failed: 0 });
      void OutputsError;
    }, 300_000);

    it('shows late loss of pay and a year to date that carries on from August on the September slip', async () => {
      const bala = (await as(st, st.employees.bala, (s) => myPayslips(s))).find(
        (m) => m.month === '2026-09-01',
      )!;
      const slip = await as(st, st.employees.bala, (s) => openPayslip(s, { slipId: bala.id }));
      const late = slip.earnings.find((l) => l.section === 'late_loss_of_pay');
      expect(late).toBeDefined();
      expect(late!.label).toMatch(/^Late loss of pay for August 2026: /);
      expect(late!.forPeriod).toBe('2026-08-01');
      expect(T(late!.amount)).toBeLessThan(0n);
      const august = (await as(st, st.employees.bala, (s) => myPayslips(s))).find(
        (m) => m.month === '2026-08-01',
      )!;
      const aug = await as(st, st.employees.bala, (s) => openPayslip(s, { slipId: august.id }));
      expect(T(slip.totals.ytdGross)).toBe(T(aug.totals.gross) + T(slip.totals.gross));
      const basic = slip.earnings.find((l) => l.label === 'Basic')!;
      expect(T(basic.ytd)).toBe(
        T(aug.earnings.find((l) => l.label === 'Basic')!.amount) + T(basic.amount),
      );
      expect((await as(st, st.employees.bala, (s) => myPayslips(s))).map((m) => m.month)).toEqual([
        '2026-09-01',
        '2026-08-01',
      ]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('August: the bank file and payment status', () => {
    const valueDate = '2026-08-31';
    let layouts: Awaited<ReturnType<typeof listLayouts>>;
    let fileId: string;
    let returned: string;
    let releasedBytes: Buffer;

    it('has two demo layouts as data, and a new bank is a new layout', async () => {
      layouts = await as(st, st.preparer, (s) => listLayouts(s));
      expect(layouts.map((l) => [l.key, l.kind])).toEqual([
        ['demo_delimited', 'delimited'],
        ['demo_fixed', 'fixed'],
      ]);
      const added = await as(st, st.preparer, (s) =>
        saveLayout(s, {
          key: 'second_demo',
          name: 'Second demo bank',
          definition: { ...DEMO_DELIMITED_LAYOUT, delimiter: '|' },
        }),
      );
      expect(added.version).toBe(1);
      const changed = await as(st, st.preparer, (s) =>
        saveLayout(s, {
          id: added.id,
          key: added.key,
          name: added.name,
          definition: DEMO_DELIMITED_LAYOUT,
        }),
      );
      expect(changed.version).toBe(2);
      expect(
        (
          await refusal(
            as(st, st.preparer, (s) =>
              saveLayout(s, {
                key: 'bad_one',
                name: 'Bad',
                definition: { ...DEMO_FIXED_LAYOUT, detail: [] },
              }),
            ),
          )
        )?.message,
      ).toBe('errors.payrollOutputs.layoutInvalid');
      expect(
        await refusal(
          as(st, st.employees.asha, (s) =>
            saveLayout(s, { key: 'x_x', name: 'Nope', definition: DEMO_DELIMITED_LAYOUT }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
    });

    it('is made only by someone with the right, and refuses (listing them) when anyone has no account', async () => {
      const layout = layouts.find((l) => l.key === 'demo_delimited')!;
      const input = {
        runId: runId(),
        layoutId: layout.id,
        debitAccountId: st.debitAccountId!,
        valueDate,
      };
      expect(
        await refusal(
          as(st, st.team.hr, (s) => generateBankFiles(s, input, { store: store.store })),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      // Asha's account is withdrawn for a moment.
      const ashaId = st.team.fx.persons.asha;
      await db()
        .update(personBankAccounts)
        .set({ status: 'withdrawn' })
        .where(eq(personBankAccounts.personId, ashaId));
      const refused = await as(st, st.preparer, (s) =>
        generateBankFiles(s, input, { store: store.store }),
      );
      expect(refused).toEqual({
        ok: false,
        reason: 'missing_accounts',
        people: [{ personId: ashaId, name: st.team.fx.names.asha }],
      });
      await db()
        .update(personBankAccounts)
        .set({ status: 'active' })
        .where(eq(personBankAccounts.personId, ashaId));
      expect(await as(st, st.preparer, (s) => listBankFiles(s, { runId: runId() }))).toEqual([]);
    });

    it('makes the file with everyone payable and not held, shows count, total and control hash, and audits without a value', async () => {
      const layout = layouts.find((l) => l.key === 'demo_delimited')!;
      const result = await as(st, st.preparer, (s) =>
        generateBankFiles(
          s,
          { runId: runId(), layoutId: layout.id, debitAccountId: st.debitAccountId!, valueDate },
          { store: store.store },
        ),
      );
      if (!result.ok) throw new Error(result.reason);
      expect(result.files).toHaveLength(1);
      const file = result.files[0]!;
      fileId = file.id;
      const reg = await as(st, st.preparer, (s) => getRegister(s, { runId: runId() }));
      expect(file).toMatchObject({
        people: 6,
        status: 'generated',
        kind: 'original',
        batchNo: 1,
        total: reg.totals.payNet,
      });
      expect(T(file.total!)).toBe(T(reg.totals.net) - T(reg.totals.heldNet));
      expect(file.controlHash).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
      const entry = (
        await db().select().from(auditLog).where(eq(auditLog.action, 'payroll.bankfile.generated'))
      )[0]!;
      expect(entry.metadata).toMatchObject({
        count: 6,
        total: file.total,
        controlHash: file.controlHash,
      });
      // The people table shows sent only after release; nobody is paid yet.
      const payments = await as(st, st.preparer, (s) => listPayments(s, { runId: runId() }));
      expect(payments.every((p) => p.status === 'prepared')).toBe(true);
      // The same people are not put in a second file.
      const again = await as(st, st.preparer, (s) =>
        generateBankFiles(
          s,
          { runId: runId(), layoutId: layout.id, debitAccountId: st.debitAccountId!, valueDate },
          { store: store.store },
        ),
      );
      expect(again).toEqual({ ok: false, reason: 'nothing_to_pay' });
    });

    it('cannot be downloaded until a second person releases it; its maker cannot release it', async () => {
      expect(
        (
          await refusal(
            as(st, st.preparer, (s) => downloadBankFile(s, { fileId }, { store: store.store })),
          )
        )?.message,
      ).toBe('errors.payrollOutputs.notReleased');
      expect(
        await refusal(as(st, st.preparer, (s) => releaseBankFile(s, { fileId }))),
      ).toBeInstanceOf(AccessDeniedError);
      // The HR administrator may release but may not download.
      const released = await as(st, st.releaser, (s) => releaseBankFile(s, { fileId }));
      expect(released).toMatchObject({
        status: 'released',
        releasedBy: expect.stringContaining('Rekha'),
      });
      expect(
        await refusal(as(st, st.releaser, (s) => releaseBankFile(s, { fileId }))),
      ).not.toBeNull();
      expect(
        await refusal(
          as(st, st.approver, (s) => downloadBankFile(s, { fileId }, { store: store.store })),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      const link = await as(st, st.releaser, (s) =>
        downloadBankFile(s, { fileId }, { store: store.store }),
      );
      releasedBytes = await fetchFile(link.url);
      const [row] = await db()
        .select()
        .from(payrollBankFiles)
        .where(eq(payrollBankFiles.id, fileId));
      const { createHash } = await import('node:crypto');
      expect(createHash('sha256').update(releasedBytes).digest('hex')).toBe(row!.fileSha256);
      // Each download is logged, with the control hash and no account number.
      const logged = await db()
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'payroll.bankfile.downloaded'));
      expect(logged).toHaveLength(1);
      // The database refuses a file released by its own maker.
      expect(
        await dbRefusal(
          db()
            .update(payrollBankFiles)
            .set({ status: 'released', releasedBy: row!.madeBy })
            .where(eq(payrollBankFiles.id, fileId)),
        ),
      ).toMatch(/cannot move|violates|check/);
    });

    it('matches its golden copy, with the full account numbers only in the file', async () => {
      golden('bank-delimited-aug.csv', releasedBytes.toString('utf8'));
      const accounts = (await db().select().from(personBankAccounts)).length;
      expect(accounts).toBeGreaterThan(5);
      // No account number anywhere else: audit, approvals, notifications, logs.
      const numbers = releasedBytes
        .toString('utf8')
        .split('\r\n')
        .slice(1, -2)
        .map((line) => line.split(',')[2]!);
      expect(numbers).toHaveLength(6);
      const audits = JSON.stringify(await db().select().from(auditLog), (_k, v) =>
        typeof v === 'bigint' ? v.toString() : v,
      );
      const other = JSON.stringify(
        (await db().execute(sql`select title, facts from approval_requests`)).rows,
      );
      const notes = JSON.stringify(await db().select().from(notifications));
      for (const number of numbers) {
        expect(audits).not.toContain(number);
        expect(other).not.toContain(number);
        expect(notes).not.toContain(number);
      }
    });

    it('also writes the fixed width layout, padded, upper case and totalled (golden)', async () => {
      const layout = layouts.find((l) => l.key === 'demo_fixed')!;
      // A second pair of eyes is not needed to look: make it for the held-free people in a scratch way.
      const { renderBankFile } = await import('./pure');
      const registerRows = await people(runId());
      const payable = registerRows.filter((p) => p.state === 'included');
      const built = renderBankFile(
        layout.definition,
        {
          debit: { number: '900000000077001', ifsc: 'DEMO0000001', name: 'Demo Helios Energy' },
          valueDate: '2026-08-31',
          fileDate: '2026-08-31',
          batch: '11',
          periodFrom: '2026-08-01',
          payDate: '2026-08-31',
        },
        payable.map((p, i) => ({
          reference: `P2608R1${i}-0001`,
          beneficiaryName: p.name,
          accountNumber: `500000000${i}`,
          ifsc: 'DEMO0000002',
          bankName: 'Demo Bank',
          accountType: 'savings',
          amount: p.payNet,
        })),
      );
      if (!built.ok) throw new Error(JSON.stringify(built.problems));
      golden('bank-fixed-aug.txt', built.text);
    });

    it('records paid from the bank’s response file, and returned with the bank’s reason', async () => {
      const layout = layouts.find((l) => l.key === 'demo_delimited')!;
      const payments = await as(st, st.preparer, (s) => listPayments(s, { runId: runId() }));
      expect(payments.every((p) => p.status === 'sent')).toBe(true);
      returned = payments.find((p) => p.personName === st.team.fx.names.bala)!.id;
      const others = payments.filter((p) => p.id !== returned);
      const text =
        'Ref,Status,Reason,Date,Bank ref\r\n' +
        others.map((p, i) => `${p.reference},SUCCESS,,31/08/2026,UTR${i}`).join('\r\n') +
        '\r\n';
      const preview = await as(st, st.verifier, (s) =>
        importPaymentResponse(s, { runId: runId(), layoutId: layout.id, text, commit: false }),
      );
      expect(preview).toMatchObject({
        committed: false,
        applied: 0,
        unknownReferences: [],
        problems: [],
      });
      expect(preview.rows).toHaveLength(5);
      expect(
        (await as(st, st.preparer, (s) => listPayments(s, { runId: runId() }))).every(
          (p) => p.status === 'sent',
        ),
      ).toBe(true);
      const done = await as(st, st.verifier, (s) =>
        importPaymentResponse(s, { runId: runId(), layoutId: layout.id, text, commit: true }),
      );
      expect(done.applied).toBe(5);
      // A response that names a reference this run does not know is refused whole.
      expect(
        (
          await refusal(
            as(st, st.verifier, (s) =>
              importPaymentResponse(s, {
                runId: runId(),
                layoutId: layout.id,
                text: 'Ref,Status,Reason,Date,Bank ref\r\nNOPE,SUCCESS,,31/08/2026,X\r\n',
                commit: true,
              }),
            ),
          )
        )?.message,
      ).toBe('errors.payrollOutputs.importHasProblems');
      const after = await as(st, st.verifier, (s) =>
        recordPaymentStatus(
          s,
          { paymentId: returned, status: 'returned', reason: 'Account closed', date: '2026-09-02' },
          { now: st.clock },
        ),
      );
      expect(after.find((p) => p.id === returned)).toMatchObject({
        status: 'returned',
        reason: 'Account closed',
        statusDate: '2026-09-02',
      });
      // A reason is required for a failure, and a date cannot be in the future.
      expect(
        (
          await refusal(
            as(st, st.verifier, (s) =>
              recordPaymentStatus(
                s,
                { paymentId: returned, status: 'failed', date: '2026-09-02' },
                { now: st.clock },
              ),
            ),
          )
        )?.message,
      ).toBe('errors.payrollOutputs.reasonNeeded');
      expect(
        (
          await refusal(
            as(st, st.verifier, (s) =>
              recordPaymentStatus(
                s,
                { paymentId: returned, status: 'paid', date: '2027-01-01' },
                { now: st.clock },
              ),
            ),
          )
        )?.message,
      ).toBe('errors.payrollOutputs.dateInFuture');
      expect(
        await refusal(
          as(st, st.team.hr, (s) =>
            recordPaymentStatus(s, { paymentId: returned, status: 'paid', date: '2026-09-02' }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      const state = await as(st, st.verifier, (s) => settlement(s, { runId: runId() }));
      expect(state).toMatchObject({ payable: 6, paid: 5, returned: 1, allPaid: false });
      expect(
        await refusal(as(st, st.verifier, (s) => recordRunPaid(s, { runId: runId() }))),
      ).not.toBeNull();
    });

    it('re-issues the returned payment in a new file for only that person, after the bank details are corrected', async () => {
      const layout = layouts.find((l) => l.key === 'demo_delimited')!;
      const balaId = st.team.fx.persons.bala;
      const input = {
        runId: runId(),
        layoutId: layout.id,
        debitAccountId: st.debitAccountId!,
        valueDate: '2026-09-03',
        personIds: [balaId],
      };
      // Anyone else cannot be re-issued.
      expect(
        (
          await refusal(
            as(st, st.preparer, (s) =>
              generateBankFiles(
                s,
                { ...input, personIds: [st.team.fx.persons.asha] },
                { store: store.store },
              ),
            ),
          )
        )?.message,
      ).toBe('errors.payrollOutputs.notReissuable');
      const bank = await as(st, st.team.hr, (s) =>
        proposeBankAccount(s, balaId, {
          accountHolderName: st.team.fx.names.bala,
          bankName: 'Demo Bank',
          ifsc: 'DEMO0000001',
          accountType: 'savings',
          accountNumber: '500088877766',
          effectiveFrom: '2026-09-01',
        }),
      );
      await as(st, st.approver, (s) => approveRequest(s, bank.approvalRequestId));
      const result = await as(st, st.preparer, (s) =>
        generateBankFiles(s, input, { store: store.store }),
      );
      if (!result.ok) throw new Error(result.reason);
      const file = result.files[0]!;
      expect(file).toMatchObject({ people: 1, kind: 'reissue', batchNo: 2 });
      await as(st, st.releaser, (s) => releaseBankFile(s, { fileId: file.id }));
      const link = await as(st, st.releaser, (s) =>
        downloadBankFile(s, { fileId: file.id }, { store: store.store }),
      );
      const text = (await fetchFile(link.url)).toString('utf8');
      expect(text.split('\r\n').filter((l) => l.includes(st.team.fx.names.bala))).toHaveLength(1);
      expect(text).toContain('500088877766');
      expect(text).not.toContain(st.team.fx.names.asha);
      const payments = await as(st, st.preparer, (s) => listPayments(s, { runId: runId() }));
      const mine = payments.filter((p) => p.personName === st.team.fx.names.bala);
      expect(mine.map((p) => [p.attempt, p.status, p.latest])).toEqual([
        [1, 'returned', false],
        [2, 'sent', true],
      ]);
      // Paid, and with everyone accounted for the run is recorded as paid from here.
      const again = await as(st, st.verifier, (s) =>
        recordPaymentStatus(
          s,
          { paymentId: mine[1]!.id, status: 'paid', date: '2026-09-03' },
          { now: st.clock },
        ),
      );
      expect(again.find((p) => p.id === mine[1]!.id)!.status).toBe('paid');
      const run = await as(st, st.verifier, (s) => getRun(s, { runId: runId() }));
      expect(run).toMatchObject({ status: 'paid' });
      expect(run.paid).toEqual({ on: '2026-09-03', reference: 'Bank file 1, 2' });
      expect(run.actors.paidBy).toContain('Vikram');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('August: the journal', () => {
    it('is blocked, with what is unmapped listed, until every code has a ledger', async () => {
      const view = await as(st, st.preparer, (s) => getJournal(s, { runId: runId() }));
      expect(view.totals).toBeNull();
      const needs = await as(st, st.preparer, (s) => mappingNeeds(s, { runId: runId() }));
      expect(view.unmapped.map((u) => u.key).sort()).toEqual(needs.map((n) => n.key).sort());
      expect(view.unmapped.length).toBeGreaterThan(10);
      expect(view.unmapped.every((u) => !/[_]/.test(u.label))).toBe(true);
      expect(
        (
          await refusal(
            as(st, st.preparer, (s) =>
              exportJournal(s, { runId: runId(), format: 'xlsx' }, { store: store.store }),
            ),
          )
        )?.message,
      ).toBe('errors.payrollOutputs.unmapped');
      expect(
        await refusal(
          as(st, st.employees.asha, (s) =>
            saveMapping(s, {
              key: 'tds',
              ledger: 'TDS',
              splitDepartment: false,
              splitCostCentre: false,
              effectiveFrom: '2026-04-01',
            }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
    });

    it('balances to the paisa once mapped, and its net payable is the bank files plus what is held', async () => {
      for (const need of await as(st, st.preparer, (s) => mappingNeeds(s, { runId: runId() }))) {
        const ledger =
          need.kind === 'earning'
            ? 'Salaries and wages'
            : need.kind === 'employer'
              ? 'Employer contributions'
              : need.kind === 'net'
                ? 'Salary payable'
                : need.kind === 'employer_payable'
                  ? 'Statutory dues payable'
                  : 'Deductions payable';
        await as(st, st.preparer, (s) =>
          saveMapping(s, {
            key: need.key,
            ledger,
            splitDepartment: need.kind === 'earning' || need.kind === 'employer',
            splitCostCentre: need.kind === 'earning',
            effectiveFrom: '2026-04-01',
          }),
        );
      }
      const view = await as(st, st.preparer, (s) => getJournal(s, { runId: runId() }));
      expect(view.unmapped).toEqual([]);
      expect(view.totals!.balanced).toBe(true);
      expect(T(view.totals!.debit)).toBe(T(view.totals!.credit));
      const payments = await as(st, st.verifier, (s) => listPayments(s, { runId: runId() }));
      const reg = await as(st, st.preparer, (s) => getRegister(s, { runId: runId() }));
      const paidOut = payments.filter((p) => p.latest).reduce((a, p) => a + T(p.amount!), 0n);
      expect(T(view.totals!.netPayable)).toBe(paidOut + T(reg.totals.heldNet));
      const salaryPayable = view.lines.filter((l) => l.ledger === 'Salary payable');
      expect(salaryPayable).toHaveLength(1);
      expect(salaryPayable[0]).toMatchObject({ side: 'credit', amount: view.totals!.netPayable });
      // Split by department and cost centre where the mapping says so.
      expect(view.lines.find((l) => l.ledger === 'Salaries and wages')!.department).toBeTruthy();
    });

    it('is exported as Excel and as a Tally voucher file; a later mapping does not change an earlier pay date', async () => {
      const xlsx = await as(st, st.preparer, (s) =>
        exportJournal(s, { runId: runId(), format: 'xlsx' }, { store: store.store }),
      );
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await fetchFile(xlsx.url)) as never);
      expect(book.getWorksheet('Journal')!.rowCount).toBeGreaterThan(5);
      const tally = await as(st, st.preparer, (s) =>
        exportJournal(
          s,
          { runId: runId(), format: 'tally', company: 'Demo Helios' },
          { store: store.store },
        ),
      );
      const xml = (await fetchFile(tally.url)).toString('utf8');
      expect(xml).toContain('<VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>');
      expect(xml).toContain('<LEDGERNAME>Salary payable</LEDGERNAME>');
      golden(
        'journal-tally-aug.xml',
        xml
          .replace(/<VOUCHERNUMBER>[^<]*<\/VOUCHERNUMBER>/, '<VOUCHERNUMBER>PAY</VOUCHERNUMBER>')
          .replace(/<(NAME|SVCURRENTCOMPANY)>[^<]*<\/\1>/g, '<$1>X</$1>'),
      );
      await as(st, st.preparer, (s) =>
        saveMapping(s, {
          key: 'net_payable',
          ledger: 'Salary payable (new)',
          splitDepartment: false,
          splitCostCentre: false,
          effectiveFrom: '2026-10-01',
        }),
      );
      const still = await as(st, st.preparer, (s) => getJournal(s, { runId: runId() }));
      expect(still.lines.some((l) => l.ledger === 'Salary payable')).toBe(true);
      expect(still.lines.some((l) => l.ledger === 'Salary payable (new)')).toBe(false);
      expect(
        await refusal(
          as(st, st.releaser, (s) => costReport(s, { dimension: 'department', runId: runId() })),
        ),
      ).toBeInstanceOf(AccessDeniedError);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('August and September: the journal files (WP-63a)', () => {
    const file = async (url: string) => (await fetchFile(url)).toString('utf8');
    const settings = (patch: {
      costBasis?: 'as_mapped' | 'department' | 'site';
      settlementPosting?: 'with_run' | 'separate';
    }) =>
      as(st, st.preparer, (s) =>
        saveJournalSettings(s, {
          tallyCompanies: {},
          costBasis: 'as_mapped',
          settlementPosting: 'with_run',
          ...patch,
        }),
      );

    /** Records these people of a made-up run as paid, from a copy of an August bank file. */
    const payRows = async (id: string, personIds: string[], tag = 'WP63') => {
      const [bankFile] = await db()
        .select()
        .from(payrollBankFiles)
        .where(and(eq(payrollBankFiles.runId, runId()), eq(payrollBankFiles.status, 'released')))
        .limit(1);
      const [sample] = await db()
        .select()
        .from(payrollPayments)
        .where(eq(payrollPayments.runId, runId()))
        .limit(1);
      const [file] = await db()
        .insert(payrollBankFiles)
        .values({ ...bankFile!, id: randomUUID(), runId: id })
        .returning();
      const made: string[] = [];
      for (const [i, personId] of personIds.entries()) {
        const paymentId = randomUUID();
        made.push(paymentId);
        await as(st, st.preparer, async (s) =>
          db()
            .insert(payrollPayments)
            .values({
              ...sample!,
              id: paymentId,
              runId: id,
              personId,
              bankFileId: file!.id,
              reference: `${tag}-${i + 1}`,
              amountEnc: await sealJson(s, SEAL.amount, 100_000n),
              attempt: 1,
              status: 'paid',
              statusDate: '2026-08-31',
            }),
        );
        await db().insert(payrollPaymentEvents).values({
          orgId: t.orgId,
          paymentId,
          status: 'paid',
          eventDate: '2026-08-31',
          source: 'manual',
        });
      }
      return made;
    };

    it('gives the same CSV again, keeps who made each file with its hash, and gives the old file back', async () => {
      const make = () =>
        as(st, st.preparer, (s) =>
          exportJournal(s, { runId: runId(), format: 'csv' }, { store: store.store }),
        );
      const first = await make();
      const second = await make();
      expect(second.sha256).toBe(first.sha256);
      expect(second.changedSince).toBeNull();
      const view = await as(st, st.preparer, (s) => getJournal(s, { runId: runId() }));
      const [read] = readJournalCsv(await file(second.url));
      expect(read!.entries).toHaveLength(view.lines.length);
      expect(imbalanceOf([read!])).toBe(0n);
      const history = await as(st, st.preparer, (s) => journalHistory(s, { runId: runId() }));
      expect(history.filter((f) => f.kind === 'journal_csv')).toHaveLength(2);
      expect(history[0]).toMatchObject({ kind: 'journal_csv', sha256: first.sha256 });
      expect(history[0]!.madeBy).toBeTruthy();
      const again = await as(st, st.preparer, (s) =>
        downloadJournalFile(s, { runId: runId(), fileId: history[0]!.id }, { store: store.store }),
      );
      expect(await file(again.url)).toBe(await file(first.url));
    });

    it('says when a file differs from the last one, and allocates by site when asked', async () => {
      await settings({ costBasis: 'site' });
      const view = await as(st, st.preparer, (s) => getJournal(s, { runId: runId() }));
      expect(view.totals!.difference).toBe('0');
      expect(view.lines.some((l) => l.site)).toBe(true);
      expect(view.lines.every((l) => !l.costCentre)).toBe(true);
      const made = await as(st, st.preparer, (s) =>
        exportJournal(s, { runId: runId(), format: 'csv' }, { store: store.store }),
      );
      expect(made.changedSince).not.toBeNull();
      await settings({});
    });

    it('warns when a file of another format books something else', async () => {
      const make = (format: 'tally' | 'csv') =>
        as(st, st.preparer, (s) =>
          exportJournal(s, { runId: runId(), format }, { store: store.store }),
        );
      await make('tally');
      expect((await make('csv')).changedSince).toBeNull();
      await make('tally');
      const needs = await as(st, st.preparer, (s) => mappingNeeds(s, { runId: runId() }));
      await as(st, st.preparer, (s) =>
        saveMapping(s, {
          key: needs.find((n) => n.kind === 'deduction')!.key,
          ledger: 'A renamed deduction',
          splitDepartment: false,
          splitCostCentre: false,
          effectiveFrom: '2026-08-01',
        }),
      );
      expect((await make('csv')).changedSince).not.toBeNull();
    });

    it('makes payment vouchers from what is recorded paid, once the bank account has a ledger', async () => {
      const before = await as(st, st.preparer, (s) => getPaymentVouchers(s, { runId: runId() }));
      expect(before.entries).toEqual([]);
      expect(before.unmapped.length).toBeGreaterThan(0);
      for (const need of await as(st, st.preparer, (s) => bankLedgerNeeds(s, { runId: runId() })))
        await as(st, st.preparer, (s) =>
          saveMapping(s, {
            key: need.key,
            ledger: 'Demo current account',
            splitDepartment: false,
            splitCostCentre: false,
            effectiveFrom: '2026-04-01',
          }),
        );
      const view = await as(st, st.preparer, (s) => getPaymentVouchers(s, { runId: runId() }));
      expect(view.unmapped).toEqual([]);
      expect(view).toMatchObject({ again: false, inFiles: 0 });
      const payments = await as(st, st.verifier, (s) => listPayments(s, { runId: runId() }));
      const paid = payments
        .filter((p) => p.status === 'paid')
        .reduce((a, p) => a + T(p.amount!), 0n);
      expect(paid).toBeGreaterThan(0n);
      expect(view.entries.reduce((a, e) => a + T(e.total), 0n)).toBe(paid);
      const make = () =>
        as(st, st.preparer, (s) =>
          exportPaymentVouchers(s, { runId: runId(), format: 'tally' }, { store: store.store }),
        );
      const made = await make();
      const read = readTallyVouchers(await file(made.url));
      expect(read.every((v) => v.type === 'Payment')).toBe(true);
      expect(imbalanceOf(read)).toBe(0n);
      // A payment goes into one file: asked again, it is the same file, said to be so.
      expect(
        await as(st, st.preparer, (s) => getPaymentVouchers(s, { runId: runId() })),
      ).toMatchObject({ again: true, inFiles: payments.filter((p) => p.status === 'paid').length });
      expect((await make()).sha256).toBe(made.sha256);
      expect(
        await refusal(as(st, st.employees.asha, (s) => getPaymentVouchers(s, { runId: runId() }))),
      ).toBeInstanceOf(AccessDeniedError);
      // Everything in that file comes back: it is not offered again as if it still held something.
      const paidRows = and(eq(payrollPayments.runId, runId()), eq(payrollPayments.status, 'paid'));
      const ids = (await db().select().from(payrollPayments).where(paidRows)).map((p) => p.id);
      await db().update(payrollPayments).set({ status: 'returned' }).where(paidRows);
      try {
        expect(
          await as(st, st.preparer, (s) => getPaymentVouchers(s, { runId: runId() })),
        ).toMatchObject({ again: false, entries: [], cameBack: ids.length, nothingNew: true });
      } finally {
        for (const id of ids)
          await db()
            .update(payrollPayments)
            .set({ status: 'paid' })
            .where(eq(payrollPayments.id, id));
      }
    });

    it('posts a settlement on its own from what the locked run holds, and keeps to that', async () => {
      // A paid run of our own made of two of August's rows, one holding a settlement's line.
      const [august] = await db().select().from(payrollRuns).where(eq(payrollRuns.id, runId()));
      const rows = await db()
        .select()
        .from(payrollRegisterRows)
        .where(
          and(eq(payrollRegisterRows.runId, runId()), eq(payrollRegisterRows.state, 'included')),
        )
        .limit(2);
      const [run] = await db()
        .insert(payrollRuns)
        .values({
          orgId: t.orgId,
          payGroupId: august!.payGroupId,
          legalEntityId: august!.legalEntityId,
          kind: 'supplementary',
          periodFrom: august!.periodFrom,
          periodTo: august!.periodTo,
          payDate: august!.payDate,
          status: 'paid',
          paidBy: st.preparer.userId,
          paidOn: august!.payDate,
        })
        .returning();
      const leaver = rows[0]!;
      await as(st, st.preparer, async (s) => {
        const body = await unsealJson<RegisterPerson>(s, SEAL.row, leaver.rowEnc);
        const amount = 250_000n;
        const changed = {
          ...body,
          lines: [
            ...body.lines,
            {
              code: 'oneoff.src.settlement.gratuity',
              section: 'earnings',
              effect: 'earning' as const,
              label: 'Gratuity',
              amount,
              forPeriod: null,
            },
          ],
          totals: {
            ...body.totals,
            gross: body.totals.gross + amount,
            net: body.totals.net + amount,
            employerCost: body.totals.employerCost + amount,
          },
          payNet: body.payNet + amount,
          ownNet: body.ownNet + amount,
        };
        await db()
          .insert(payrollRegisterRows)
          .values([
            {
              ...leaver,
              id: randomUUID(),
              runId: run!.id,
              rowEnc: await sealJson(s, SEAL.row, changed),
            },
            { ...rows[1]!, id: randomUUID(), runId: run!.id },
          ]);
      });
      const id = run!.id;
      for (const need of await as(st, st.preparer, (s) => mappingNeeds(s, { runId: id }))) {
        const view = await as(st, st.preparer, (s) => getJournal(s, { runId: id }));
        if (!view.unmapped.some((u) => u.key === need.key)) continue;
        await as(st, st.preparer, (s) =>
          saveMapping(s, {
            key: need.key,
            ledger: `Ledger ${need.key}`,
            splitDepartment: false,
            splitCostCentre: false,
            effectiveFrom: '2026-04-01',
          }),
        );
      }
      const whole = await as(st, st.preparer, (s) => getJournal(s, { runId: id }));
      expect(whole.settlements).toEqual([]);
      try {
        await settings({ settlementPosting: 'separate' });
        const unpaid = await as(st, st.preparer, (s) => getJournal(s, { runId: id }));
        // Paid outside a bank file: the run's paid mark is all there is, and it is said so.
        expect(unpaid.settlements.map((x) => [x.personId, x.paid, x.restsOnRun])).toEqual([
          [leaver.personId, true, true],
        ]);
        const cheque = await as(st, st.preparer, (s) =>
          exportSettlementVoucher(
            s,
            { runId: id, personId: leaver.personId, format: 'tally' },
            { store: store.store },
          ),
        );
        expect(readTallyVouchers(await file(cheque.url))[0]!.narration).toContain(
          'no bank payment',
        );
        // A payment of their own that has not gone through is not overridden by the run's mark.
        const paymentIds = await payRows(id, [leaver.personId, rows[1]!.personId]);
        await db()
          .update(payrollPayments)
          .set({ status: 'failed' })
          .where(eq(payrollPayments.id, paymentIds[0]!));
        const failed = await as(st, st.preparer, (s) => getJournal(s, { runId: id }));
        expect(failed.settlements[0]).toMatchObject({ paid: false, restsOnRun: false });
        expect(
          (
            await refusal(
              as(st, st.preparer, (s) =>
                exportSettlementVoucher(
                  s,
                  { runId: id, personId: leaver.personId, format: 'tally' },
                  { store: store.store },
                ),
              ),
            )
          )?.message,
        ).toBe('errors.payrollOutputs.settlementNotPaid');
        await db()
          .update(payrollPayments)
          .set({ status: 'paid' })
          .where(eq(payrollPayments.id, paymentIds[0]!));
        const rest = await as(st, st.preparer, (s) => getJournal(s, { runId: id }));
        expect(rest.posting).toBe('separate');
        expect(rest.settlements.map((x) => [x.personId, x.paid, x.restsOnRun])).toEqual([
          [leaver.personId, true, false],
        ]);
        expect(rest.totals!.balanced).toBe(true);
        // A payment that comes back after it went into a file is not booked by the remade one.
        const vouchers = () => as(st, st.preparer, (s) => getPaymentVouchers(s, { runId: id }));
        await as(st, st.preparer, (s) =>
          exportPaymentVouchers(s, { runId: id, format: 'csv' }, { store: store.store }),
        );
        const both = await vouchers();
        await db()
          .update(payrollPayments)
          .set({ status: 'returned' })
          .where(eq(payrollPayments.id, paymentIds[1]!));
        const left = await vouchers();
        expect(left).toMatchObject({ again: true, cameBack: 1 });
        const total = (v: typeof both) => v.entries.reduce((a, e) => a + T(e.total), 0n);
        expect(total(left)).toBeLessThan(total(both));
        expect(total(left)).toBeGreaterThan(0n);
        // Paid again after coming back, it is booked afresh, and the earlier entry said to go.
        await db()
          .update(payrollPayments)
          .set({ status: 'paid' })
          .where(eq(payrollPayments.id, paymentIds[1]!));
        for (const status of ['returned', 'paid'] as const)
          await db().insert(payrollPaymentEvents).values({
            orgId: t.orgId,
            paymentId: paymentIds[1]!,
            status,
            eventDate: '2026-08-31',
            source: 'manual',
          });
        const anew = await vouchers();
        expect(anew).toMatchObject({ again: false, rebooked: 1, cameBack: 0 });
        expect(total(anew)).toBe(total(both) - total(left));
        // A corrected date is another thing to book too.
        await db().insert(payrollPaymentEvents).values({
          orgId: t.orgId,
          paymentId: paymentIds[0]!,
          status: 'paid',
          eventDate: '2026-08-30',
          source: 'manual',
        });
        expect((await vouchers()).rebooked).toBe(2);
        const own = await as(st, st.preparer, (s) =>
          exportSettlementVoucher(
            s,
            { runId: id, personId: leaver.personId, format: 'tally' },
            { store: store.store },
          ),
        );
        const [voucher] = readTallyVouchers(await file(own.url));
        expect(
          (await as(st, st.preparer, (s) => getJournal(s, { runId: id }))).settlements[0]!.made,
        ).toBe(true);
        expect(imbalanceOf([voucher!])).toBe(0n);
        const debit = voucher!.entries
          .filter((e) => e.side === 'debit')
          .reduce((a, e) => a + e.amount, 0n);
        // Nothing is lost or doubled: the run without them and their voucher make the whole run.
        expect(T(rest.totals!.debit) + debit).toBe(T(whole.totals!.debit));
        // The run keeps the choice its first file used, whatever the setting says later.
        await settings({ settlementPosting: 'with_run' });
        expect((await as(st, st.preparer, (s) => getJournal(s, { runId: id }))).posting).toBe(
          'separate',
        );
        // August's files were made posting with the run, so August stays that way.
        await settings({ settlementPosting: 'separate' });
        expect((await as(st, st.preparer, (s) => getJournal(s, { runId: runId() }))).posting).toBe(
          'with_run',
        );
        expect(
          (
            await refusal(
              as(st, st.preparer, (s) =>
                exportSettlementVoucher(
                  s,
                  { runId: runId(), personId: leaver.personId, format: 'csv' },
                  { store: store.store },
                ),
              ),
            )
          )?.message,
        ).toBe('errors.payrollOutputs.postedWithRun');
      } finally {
        await settings({});
      }
    });

    it('books a held settlement once, when the run that released it has paid it', async () => {
      const [august] = await db().select().from(payrollRuns).where(eq(payrollRuns.id, runId()));
      const [sample] = await db()
        .select()
        .from(payrollRegisterRows)
        .where(
          and(eq(payrollRegisterRows.runId, runId()), eq(payrollRegisterRows.state, 'included')),
        )
        .limit(1);
      const runOf = async (values: Partial<typeof payrollRuns.$inferInsert>) => {
        const [run] = await db()
          .insert(payrollRuns)
          .values({
            orgId: t.orgId,
            payGroupId: august!.payGroupId,
            legalEntityId: august!.legalEntityId,
            kind: 'supplementary',
            periodFrom: august!.periodFrom,
            periodTo: august!.periodTo,
            payDate: august!.payDate,
            status: 'draft',
            ...values,
          })
          .returning();
        return run!.id;
      };
      // Run A holds the person; run B, locked and not yet paid, releases them.
      const a = await runOf({});
      const b = await runOf({ status: 'locked' });
      const personId = sample!.personId;
      await db().insert(payrollHolds).values({
        orgId: t.orgId,
        runId: a,
        personId,
        reason: 'Clearance not received',
        status: 'released',
        releasedInRunId: b,
      });
      for (const status of ['verifying', 'approving', 'approved', 'locked'] as const)
        await db().update(payrollRuns).set({ status }).where(eq(payrollRuns.id, a));
      await db()
        .update(payrollRuns)
        .set({ status: 'paid', paidBy: st.preparer.userId, paidOn: august!.payDate })
        .where(eq(payrollRuns.id, a));
      const held = 250_000n;
      await as(st, st.preparer, async (s) => {
        const body = await unsealJson<RegisterPerson>(s, SEAL.row, sample!.rowEnc);
        const settlement = {
          ...body,
          lines: [
            {
              code: 'oneoff.src.settlement.gratuity',
              section: 'earnings',
              effect: 'earning' as const,
              label: 'Gratuity',
              amount: held,
              forPeriod: null,
            },
          ],
          totals: {
            gross: held,
            deductions: 0n,
            net: held,
            employerContributions: 0n,
            employerCost: held,
          },
          payNet: 0n,
          ownNet: held,
          heldNet: held,
          releasedNet: 0n,
        };
        const release = {
          ...settlement,
          lines: [],
          totals: {
            gross: 0n,
            deductions: 0n,
            net: 0n,
            employerContributions: 0n,
            employerCost: 0n,
          },
          payNet: held,
          ownNet: 0n,
          heldNet: 0n,
          releasedNet: held,
          releasedFromPeriod: august!.periodFrom,
        };
        await db()
          .insert(payrollRegisterRows)
          .values([
            {
              ...sample!,
              id: randomUUID(),
              runId: a,
              state: 'held',
              rowEnc: await sealJson(s, SEAL.row, settlement),
            },
            {
              ...sample!,
              id: randomUUID(),
              runId: b,
              mode: 'release',
              rowEnc: await sealJson(s, SEAL.row, release),
            },
          ]);
      });
      const mapAll = async (id: string) => {
        for (const need of await as(st, st.preparer, (s) => mappingNeeds(s, { runId: id }))) {
          const view = await as(st, st.preparer, (s) => getJournal(s, { runId: id }));
          if (!view.unmapped.some((u) => u.key === need.key)) continue;
          await as(st, st.preparer, (s) =>
            saveMapping(s, {
              key: need.key,
              ledger: `Ledger ${need.key}`,
              splitDepartment: false,
              splitCostCentre: false,
              effectiveFrom: '2026-04-01',
            }),
          );
        }
      };
      try {
        await settings({ settlementPosting: 'separate' });
        await mapAll(a);
        await mapAll(b);
        const own = async () =>
          (await as(st, st.preparer, (s) => getJournal(s, { runId: a }))).settlements[0]!;
        const make = () =>
          as(st, st.preparer, (s) =>
            exportSettlementVoucher(
              s,
              { runId: a, personId, format: 'tally' },
              { store: store.store },
            ),
          );
        // Released, and the releasing run has not paid yet: A's own paid mark counts for nothing.
        expect(await own()).toMatchObject({ paid: false, restsOnRun: false, made: false });
        expect((await refusal(make()))?.message).toBe('errors.payrollOutputs.settlementNotPaid');
        await payRows(b, [personId], 'WP63REL');
        expect(await own()).toMatchObject({ paid: true, restsOnRun: false, made: false });
        expect((await own()).paidIn).toContain('supplementary');
        const first = await make();
        const [voucher] = readTallyVouchers(await file(first.url));
        expect(voucher!.date).toBe('2026-08-31');
        expect(voucher!.narration).toContain('payment WP63REL-1');
        expect((await make()).sha256).toBe(first.sha256);
        expect((await own()).made).toBe(true);
        // The releasing run moves the liability and books no salary of its own for them.
        const release = await as(st, st.preparer, (s) => getJournal(s, { runId: b }));
        expect(release.settlements).toEqual([]);
        expect(T(release.totals!.debit)).toBe(held);
      } finally {
        await settings({});
      }
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('cost reports', () => {
    it('match the register by department, grade, entity and location, and never show one person', async () => {
      const reg = await as(st, st.preparer, (s) => getRegister(s, { runId: runId() }));
      await as(st, st.preparer, (s) => saveOutputSettings(s, { costMinGroup: 1 }));
      for (const dimension of ['department', 'grade', 'entity', 'location'] as const) {
        const report = await as(st, st.approver, (s) =>
          costReport(s, { dimension, runId: runId() }),
        );
        expect(report.totals).toMatchObject({
          headcount: 7,
          gross: reg.totals.gross,
          employerContributions: reg.totals.employerContributions,
          cost: reg.totals.employerCost,
        });
        expect(report.groups.reduce((a, g) => a + T(g.cost), 0n)).toBe(T(reg.totals.employerCost));
      }
      const byDepartment = await as(st, st.approver, (s) =>
        costReport(s, { dimension: 'department', runId: runId() }),
      );
      for (const d of reg.byDepartment)
        expect(byDepartment.groups.find((g) => g.label === d.name)).toMatchObject({
          gross: d.gross,
          headcount: d.headcount,
        });
      // A group smaller than the minimum is not shown on its own.
      await as(st, st.preparer, (s) => saveOutputSettings(s, { costMinGroup: 8 }));
      const merged = await as(st, st.approver, (s) =>
        costReport(s, { dimension: 'department', runId: runId() }),
      );
      expect(merged.groups.every((g) => g.headcount >= 8 || merged.groups.length === 1)).toBe(true);
      expect(merged.totals.cost).toBe(byDepartment.totals.cost);
      await as(st, st.preparer, (s) => saveOutputSettings(s, { costMinGroup: 1 }));
    });

    it('compares a range with the months before it, and gives an Excel file of aggregates', async () => {
      const range = await as(st, st.approver, (s) =>
        costReport(s, { dimension: 'department', from: '2026-09-01', to: '2026-09-30' }),
      );
      expect(range.scope).toEqual({ kind: 'range', from: '2026-09-01', to: '2026-09-01' });
      expect(range.previous).toEqual({ from: '2026-08-01', to: '2026-08-01' });
      expect(range.groups[0]!.change).not.toBeNull();
      const run = await as(st, st.approver, (s) =>
        costReport(s, { dimension: 'department', runId: st.runs.sep! }),
      );
      expect(run.previous).toEqual({ from: '2026-08-01', to: '2026-08-31' });
      const bytes = await as(st, st.approver, (s) =>
        costReportWorkbook(s, { dimension: 'department', from: '2026-08-01', to: '2026-09-30' }),
      );
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(bytes as never);
      expect(book.getWorksheet('Cost')!.rowCount).toBe(1 + range.groups.length + 1);
      expect(
        await refusal(
          as(st, st.preparer, (s) => costReport(s, { dimension: 'grade', runId: runId() })),
        ),
      ).toBeInstanceOf(AccessDeniedError);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a supplementary run that releases the held person', () => {
    it('gives the released person a slip when the run is paid, and its own file and slip for the award', async () => {
      const supp = await lockSupplementary(st);
      await sweep();
      // Bala's award has a slip at once, marked as supplementary; the held person's waits for payment.
      const balaSlip = (await slipOf(supp, 'bala'))!;
      const slip = await as(st, st.employees.bala, (s) => openPayslip(s, { slipId: balaSlip.id }));
      expect(slip.kind).toBe('supplementary');
      expect(await slipOf(supp, 'dev')).toBeUndefined();
      const reg = await as(st, st.preparer, (s) => getRegister(s, { runId: supp }));
      expect(reg.rows.find((r) => r.name === st.team.fx.names.dev)!.state).toBe('released');
      const summary = await as(st, st.preparer, (s) => runSummary(s, { runId: supp }));
      expect(reg.totals.payNet).toBe(summary.totals.payNet);
      // The file of this run holds the released person and the award.
      const layouts = await as(st, st.preparer, (s) => listLayouts(s));
      const made = await as(st, st.preparer, (s) =>
        generateBankFiles(
          s,
          {
            runId: supp,
            layoutId: layouts.find((l) => l.key === 'demo_fixed')!.id,
            debitAccountId: st.debitAccountId!,
            valueDate: '2026-09-28',
          },
          { store: store.store },
        ),
      );
      if (!made.ok) throw new Error(JSON.stringify(made));
      expect(made.files[0]).toMatchObject({ people: 2, total: summary.totals.payNet });
      await as(st, st.releaser, (s) => releaseBankFile(s, { fileId: made.files[0]!.id }));
      for (const p of await as(st, st.verifier, (s) => listPayments(s, { runId: supp })))
        await as(st, st.verifier, (s) =>
          recordPaymentStatus(
            s,
            { paymentId: p.id, status: 'paid', date: '2026-09-28' },
            { now: st.clock },
          ),
        );
      expect((await as(st, st.verifier, (s) => getRun(s, { runId: supp }))).status).toBe('paid');
      await sweep();
      const devSlip = (await slipOf(supp, 'dev'))!;
      expect(devSlip).toMatchObject({
        kind: 'supplementary',
        status: 'ready',
        periodFrom: '2026-08-01',
      });
      const view = await as(st, st.preparer, (s) => openPayslip(s, { slipId: devSlip.id }));
      expect(view.releasedFrom).toBe('2026-08-01');
      const original = (await people(runId())).find((p) => p.name === st.team.fx.names.dev)!;
      expect(T(view.totals.net)).toBe(original.totals.net);
      void runPeopleLocked;
    }, 300_000);
  });

  // ---------------------------------------------------------------------------------------------
  // Last: it adds a second legal entity, with a locked run of its own in August and in September.
  describe('cost reports across legal entities', () => {
    let own: string;
    let other: string;
    let theirRun: string;
    let scoped: Actor;
    const report = (who: Actor, input: Partial<CostReportInput> = {}) =>
      as(st, who, (s) =>
        costReport(s, {
          dimension: 'entity',
          from: '2026-09-01',
          to: '2026-09-30',
          ...input,
        }),
      );

    beforeAll(async () => {
      own = st.team.fx.entityId;
      const [mine] = await db().select().from(legalEntities).where(eq(legalEntities.id, own));
      const [entity] = await db()
        .insert(legalEntities)
        .values({
          orgId: t.orgId,
          code: 'WPOB',
          legalName: 'Second Demo Entity',
          addressLine1: 'Invented Road',
          city: 'Pune',
          stateCode: 'MH',
          pincode: '411001',
        })
        .returning();
      other = entity!.id;
      const [group] = await db()
        .insert(payrollPayGroups)
        .values({ orgId: t.orgId, legalEntityId: other, code: 'WPOB-MONTHLY', name: 'Second' })
        .returning();
      // One person paid in each month: a copy of one of the story's own rows.
      const [row] = await db()
        .select()
        .from(payrollRegisterRows)
        .where(eq(payrollRegisterRows.runId, runId()))
        .limit(1);
      for (const [periodFrom, periodTo] of [
        ['2026-08-01', '2026-08-31'],
        ['2026-09-01', '2026-09-30'],
      ] as const) {
        const [run] = await db()
          .insert(payrollRuns)
          .values({
            orgId: t.orgId,
            payGroupId: group!.id,
            legalEntityId: other,
            periodFrom,
            periodTo,
            payDate: periodTo,
            status: 'locked',
          })
          .returning();
        theirRun = run!.id;
        await db()
          .insert(payrollRegisterRows)
          .values({ ...row!, id: randomUUID(), runId: theirRun, legalEntityId: other });
      }
      const admin = await createCompStaff(t, {
        name: 'Esha Entity-Admin',
        roleKey: 'hr_admin',
        scope: { entity: mine!.code },
      });
      scoped = await admin.actor();
    });

    it('gives a viewer of one entity that entity alone, this period and the one before', async () => {
      const everything = await report(st.approver);
      expect(everything.groups.map((g) => g.key).sort()).toEqual([own, other].sort());
      // Groups carry the change from the months before, so this covers the comparison too.
      const narrowed = await report(st.approver, { legalEntityId: own });
      const theirs = await report(scoped);
      expect(theirs.groups).toEqual(narrowed.groups);
      expect(theirs.totals).toEqual(narrowed.totals);
      expect(theirs.previous).toEqual({ from: '2026-08-01', to: '2026-08-01' });
    });

    it('gives nothing of an entity outside that scope, however it is asked for', async () => {
      const asked = await report(scoped, { legalEntityId: other });
      expect(asked.groups).toEqual([]);
      expect(asked.totals).toMatchObject({ headcount: 0, cost: '0' });
      expect(asked.previous).toBeNull();
      expect(
        await refusal(
          as(st, scoped, (s) => costReport(s, { dimension: 'entity', runId: theirRun })),
        ),
      ).toBeInstanceOf(NotFoundError);
    });

    it('holds to the scope of the cost permission where runs are read more widely', async () => {
      const wider: Actor = {
        ...scoped,
        grants: [
          ...scoped.grants,
          {
            permission: 'payroll.run.read',
            scopeType: 'all',
            scopeRef: null,
            departmentIds: [],
            roleKey: 'test',
          },
        ],
      };
      expect((await report(wider)).groups.map((g) => g.key)).toEqual([own]);
      expect(
        await refusal(
          as(st, wider, (s) => costReport(s, { dimension: 'entity', runId: theirRun })),
        ),
      ).toBeInstanceOf(NotFoundError);
    });
  });
});
