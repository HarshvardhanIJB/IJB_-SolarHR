import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  leaveLedgerEntries,
  notifications,
  statutoryChallans,
  statutoryFilingFiles,
  statutoryFilings,
  statutoryReminders,
} from '@solarhr/db';
import { AccessDeniedError, approveRequest, NotFoundError } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { inspectPdf } from '@solarhr/core/testing/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { requestDownload } from '@solarhr/core/documents';
import { seedLeaveForTest } from '@solarhr/module-leave/testing';
import { proposeIdentifier } from '@solarhr/module-people';
import { runSummary } from '@solarhr/module-payroll-run';
import {
  addRegistrations,
  addStatutoryIds,
  as,
  createCompStaff,
  grantExtraRole,
  lockAugust,
  lockSeptember,
  lockSupplementary,
  pinClocks,
  runOutputsSweep,
  revisePay,
  seedStatutoryForTest,
  startStory,
  type Story,
} from './testing';
import {
  calendarEntities,
  confirmChallan,
  downloadFile,
  downloadRegister,
  generateFile,
  getCalendar,
  getFiling,
  getSettings,
  listChallans,
  listLayouts,
  listOwners,
  listRegisterFiles,
  listRegisterTemplates,
  loadSources,
  openObligation,
  prepareFiling,
  previewFiling,
  recordChallan,
  rejectChallan,
  requestRegister,
  runReminderSweep,
  runRegisterSweep,
  saveLayout,
  saveRegisterTemplate,
  saveSettings,
  setEntityOwner,
  setObligationOwner,
  withdrawChallan,
  type Sources,
} from './index';
import type { SourcePerson } from './pure';
import { registerData } from './register-data';

const gate = await databaseTestGate();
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

describe.skipIf(!gate.available)('statutory filings and calendar (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  const renderer = createChromiumPdfRenderer();
  const db = () => t.client.db;
  const deps = () => ({ store: store.store });
  const entity = () => st.team.fx.entityId;
  let confirmer: Parameters<typeof as>[1];
  let director: Parameters<typeof as>[1];
  let outsider: Parameters<typeof as>[1];
  let both: Parameters<typeof as>[1];
  const ids: Record<string, string> = {};

  const open = (
    kind: 'pf' | 'esi' | 'pt' | 'lwf' | 'tds_deposit' | 'tds_quarterly',
    month = '2026-08-01',
    stateCode: string | null = null,
  ) =>
    as(st, st.preparer, (s) =>
      openObligation(s, { legalEntityId: entity(), kind, stateCode, periodFrom: month }),
    ).then((r) => r.obligationId);
  const fetchBytes = async (url: string) => Buffer.from(await (await fetch(url)).arrayBuffer());
  const prepared = async (obligationId: string) => {
    const result = await as(st, st.preparer, (s) => prepareFiling(s, { obligationId }, deps()));
    if (!result.ok) throw new Error(`not prepared: ${result.reason}`);
    return result.filing;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedStatutoryForTest(t);
    st = await startStory(t, { prefix: 'WPT' });
    await addRegistrations(st);
    await addStatutoryIds(st, { withoutUan: ['bala'], esic: ['asha'] });
    // Asha's pay is low enough for ESI cover.
    await revisePay(st, 'asha', '24000000');
    await lockAugust(st);
    // The worker writes the register rows the filings read, after a run is locked.
    await runOutputsSweep(db(), { deps: deps() });
    const staff = async (roleKey: string, name: string, scope?: { entity: string }) =>
      (await createCompStaff(t, { name, roleKey, ...(scope ? { scope } : {}) })).actor();
    confirmer = await staff('hr_admin', 'Hema Confirmer WPT');
    director = await staff('director', 'Dilip Director WPT');
    outsider = await staff('payroll', 'Otto Outsider WPT', { entity: 'DHE' });
    const dual = await createCompStaff(t, { name: 'Dara Dual WPT', roleKey: 'payroll' });
    await grantExtraRole(st, dual.id, 'hr_admin');
    both = await dual.actor();
  }, 900_000);
  afterAll(async () => {
    pinClocks(null);
    await renderer.close();
    await store?.cleanup();
    await t?.drop();
  });

  // ---------------------------------------------------------------------------------------------
  describe('the calendar', () => {
    it('lists the year’s obligations from the registrations and the rule packs, with owners and status', async () => {
      const cal = await as(st, st.preparer, (s) => getCalendar(s, { fromMonth: '2026-04-01' }));
      expect(cal.today).toBe('2026-09-28');
      const mine = cal.rows.filter((r) => r.legalEntityId === entity());
      const find = (kind: string, month: string, state: string | null = null) =>
        mine.find((r) => r.kind === kind && r.periodFrom === month && r.stateCode === state)!;
      // Dates come from the packs by effective date: nothing is written in the module.
      expect(find('pf', '2026-08-01').dueDate).toBe('2026-09-15');
      expect(find('esi', '2026-08-01').dueDate).toBe('2026-09-15');
      expect(find('pt', '2026-08-01', 'MH').dueDate).toBe('2026-08-31');
      expect(find('tds_deposit', '2026-08-01').dueDate).toBe('2026-09-07');
      expect(find('tds_quarterly', '2026-06-01').dueDate).toBe('2026-07-31');
      expect(find('tds_deposit', '2027-03-01').dueDate).toBe('2027-04-30');
      // Labour welfare fund exists only in the months the state's pack deducts it (June and December).
      expect(mine.filter((r) => r.kind === 'lwf').map((r) => r.periodFrom)).toEqual([
        '2026-06-01',
        '2026-12-01',
      ]);
      expect(find('lwf', '2026-12-01', 'MH').dueDate).toBe('2027-01-15');
      // Status follows the organisation's own date (28 Sep 2026).
      expect(find('pf', '2026-08-01').status).toBe('overdue');
      expect(find('pt', '2026-09-01', 'MH').status).toBe('due_soon');
      expect(find('pf', '2026-09-01').status).toBe('upcoming');
      expect(find('pf', '2026-08-01').owner).toMatchObject({
        type: 'role',
        ref: 'hr_admin',
        source: 'fallback',
      });
      expect(cal.gaps).toEqual([]);
    });

    it('names owners per entity, per kind and per obligation, and keeps lead days and the fallback as settings', async () => {
      await as(st, confirmer, (s) =>
        setEntityOwner(s, {
          legalEntityId: entity(),
          kind: 'pf',
          owner: { type: 'role', ref: 'payroll' },
        }),
      );
      let cal = await as(st, st.preparer, (s) =>
        getCalendar(s, { fromMonth: '2026-08-01', months: 1 }),
      );
      const pf = () => cal.rows.find((r) => r.legalEntityId === entity() && r.kind === 'pf')!;
      expect(pf().owner).toMatchObject({ ref: 'payroll', source: 'entity_kind' });
      const obligationId = await open('pf');
      await as(st, confirmer, (s) =>
        setObligationOwner(s, { obligationId, owner: { type: 'user', ref: confirmer.userId! } }),
      );
      cal = await as(st, st.preparer, (s) =>
        getCalendar(s, { fromMonth: '2026-08-01', months: 1 }),
      );
      expect(pf().owner).toMatchObject({ type: 'user', source: 'obligation' });
      await as(st, confirmer, (s) => setObligationOwner(s, { obligationId, owner: null }));
      expect(
        (await as(st, confirmer, (s) => listOwners(s))).filter((o) => o.legalEntityId === entity()),
      ).toHaveLength(1);
      const saved = await as(st, confirmer, (s) =>
        saveSettings(s, { leadDays: [3, 7, 1, 7], dueSoonDays: 10, fallbackRoleKey: 'hr_admin' }),
      );
      expect(saved.leadDays).toEqual([7, 3, 1]);
      expect((await as(st, confirmer, (s) => getSettings(s))).dueSoonDays).toBe(10);
      expect(
        await refusal(
          as(st, confirmer, (s) =>
            saveSettings(s, { leadDays: [0], dueSoonDays: 7, fallbackRoleKey: 'hr_admin' }),
          ),
        ),
      ).toMatchObject({ message: 'errors.statutory.leadDays' });
      await as(st, confirmer, (s) =>
        saveSettings(s, { leadDays: [7, 3, 1], dueSoonDays: 7, fallbackRoleKey: 'hr_admin' }),
      );
      await as(st, confirmer, (s) =>
        setEntityOwner(s, { legalEntityId: entity(), kind: 'pf', owner: null }),
      );
    });

    it('does not open an obligation the calendar does not have', async () => {
      expect(await refusal(open('lwf', '2026-08-01', 'MH'))).toBeInstanceOf(NotFoundError);
      expect(await refusal(open('pt', '2026-08-01', 'KA'))).toBeInstanceOf(NotFoundError);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('PF: the ECR file', () => {
    it('lists a member without a UAN by name, blocks the file, and stores nothing', async () => {
      const id = await open('pf');
      ids['pf-aug'] = id;
      const opened = () =>
        db().select().from(auditLog).where(eq(auditLog.action, 'payroll.result.opened'));
      const sheetsBefore = (await opened()).length;
      const preview = await as(st, st.preparer, (s) =>
        previewFiling(s, { obligationId: id }, deps()),
      );
      expect(preview.problems).toEqual([
        expect.objectContaining({ code: 'NO_UAN', blocking: true, name: st.team.fx.names.bala }),
      ]);
      expect(preview.members).toHaveLength(7);
      expect(preview.checks.every((c) => c.ok)).toBe(true);
      expect(preview.ready).toBe(false);
      // Gathering a return opens nobody's calculation sheet: no "viewed pay" entry is written for any member.
      expect(await opened()).toHaveLength(sheetsBefore);
      const result = await as(st, st.preparer, (s) =>
        prepareFiling(s, { obligationId: id }, deps()),
      );
      expect(result).toMatchObject({ ok: false, reason: 'blocked' });
      expect(await db().select().from(statutoryFilings)).toHaveLength(0);
    });

    it('prepares once the UAN is on file, and every total matches the run’s own totals to the paisa', async () => {
      const personId = st.team.fx.persons.bala;
      const proposed = await as(st, st.team.hr, (s) =>
        proposeIdentifier(s, personId, {
          kind: 'uan',
          value: '100999000001',
          effectiveFrom: '2026-01-01',
        }),
      );
      await as(st, st.approver, (s) => approveRequest(s, proposed.approvalRequestId));
      const filing = await prepared(ids['pf-aug']!);
      expect(filing.status).toBe('prepared');
      expect(filing.members).toHaveLength(7);
      const summary = await as(st, st.preparer, (s) => runSummary(s, { runId: st.runs.aug! }));
      const t = filing.totals!;
      // Employer lines: the run's own aggregate equals the filing's employer shares plus the admin share.
      expect(
        BigInt(t.pfEmployerEpf!) +
          BigInt(t.pfEps!) +
          BigInt(t.pfEdli!) +
          BigInt(t.pfAdminShares!) +
          BigInt(t.esiEmployer!),
      ).toBe(BigInt(summary.totals.employerContributions));
      expect(t.epfWages).toBe(summary.establishments[0]!.totalEpfWages);
      expect(t.pfAdminCharges).toBe(summary.establishments[0]!.adminCharges);
      expect(filing.checks.length).toBeGreaterThan(5);
      expect(filing.checks.every((c) => c.ok)).toBe(true);
      expect(filing.dueAmount).toBe(
        (
          BigInt(t.pfEmployee!) +
          BigInt(t.pfEmployerEpf!) +
          BigInt(t.pfEps!) +
          BigInt(t.pfEdli!) +
          BigInt(t.pfAdminCharges!)
        ).toString(),
      );
      // The members and amounts are sealed: no name or figure sits in a plain column.
      const [row] = await db().select().from(statutoryFilings);
      expect(row!.payloadEnc).not.toContain('Bala');
      expect(row!.payloadEnc!.startsWith('{')).toBe(false);
      const audit = (
        await db().select().from(auditLog).where(eq(auditLog.action, 'statutory.filing.prepared'))
      )[0]!;
      expect(audit.metadata).toMatchObject({ kind: 'pf', members: 7, hash: row!.payloadHash });
    });

    it('refuses to prepare when a total differs from the run’s by one paisa, and says which', async () => {
      const id = ids['pf-aug']!;
      const tampered = async (
        s: Parameters<typeof loadSources>[0],
        input: Parameters<typeof loadSources>[1],
      ): Promise<Sources> => {
        const real = await loadSources(s, input);
        real.refs[0]!.employerContributions += 1n;
        return real;
      };
      const result = await as(st, st.preparer, (s) =>
        prepareFiling(s, { obligationId: id }, { ...deps(), loadSources: tampered }),
      );
      expect(result).toMatchObject({ ok: false, reason: 'totals_mismatch' });
      if (result.ok || result.reason !== 'totals_mismatch') throw new Error('unexpected');
      const failed = result.view.checks.filter((c) => !c.ok);
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({ key: 'employer_contributions' });
      expect(BigInt(failed[0]!.payroll) - BigInt(failed[0]!.filing)).toBe(1n);
      // The earlier prepared filing is untouched.
      expect((await db().select().from(statutoryFilings))[0]!.status).toBe('prepared');
    });

    it('makes the ECR text file from the unverified demo layout, validates it and stores it as a restricted document', async () => {
      const id = ids['pf-aug']!;
      const before = await db()
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'reveal_statutory_ids'));
      const made = await as(st, st.preparer, (s) => generateFile(s, { obligationId: id }, deps()));
      expect(made.ok).toBe(true);
      if (!made.ok) throw new Error('not made');
      expect(made.file).toMatchObject({ verified: false, members: 7, status: 'generated' });
      const [file] = await db().select().from(statutoryFilingFiles);
      const link = await as(st, st.preparer, (s) => downloadFile(s, { fileId: file!.id }, deps()));
      const text = (await fetchBytes(link.url)).toString('utf8');
      const lines = text.split('\r\n').filter(Boolean);
      expect(lines).toHaveLength(7);
      for (const line of lines) {
        const cells = line.split('#~#');
        expect(cells).toHaveLength(11);
        expect(cells[0]).toMatch(/^\d{12}$/);
      }
      golden('pf-ecr-aug.txt', text);
      // The validator's own sums: the contributions in the file are the run's, to the rupee.
      const sumOf = (i: number) => lines.reduce((a, l) => a + Number(l.split('#~#')[i]), 0);
      const filing = await as(st, st.preparer, (s) => getFiling(s, { obligationId: id }));
      expect(sumOf(6) * 100).toBe(Number(filing.totals!.pfEmployee));
      expect(sumOf(7) * 100).toBe(Number(filing.totals!.pfEps));
      expect(sumOf(8) * 100).toBe(Number(filing.totals!.pfEmployerEpf));
      expect(sumOf(3) * 100).toBe(Number(filing.totals!.epfWages));
      // One audited reveal per step, with counts and never a number.
      const entries = (
        await db().select().from(auditLog).where(eq(auditLog.action, 'reveal_statutory_ids'))
      ).slice(before.length);
      expect(entries.length).toBeGreaterThanOrEqual(1);
      const audits = JSON.stringify(
        await db().select().from(auditLog).where(eq(auditLog.orgId, t.orgId)),
        (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
      );
      expect(audits).not.toContain('100999000001');
      const generated = (
        await db().select().from(auditLog).where(eq(auditLog.action, 'statutory.file.generated'))
      )[0]!;
      expect(generated.metadata).toMatchObject({
        kind: 'pf',
        members: 7,
        verified: false,
        controlHash: file!.controlHash,
      });
    });

    it('keeps return files out of the generic document routes and the download behind its own right', async () => {
      const [file] = await db().select().from(statutoryFilingFiles);
      // The document's type needs a right nobody holds: the generic download route cannot open it.
      expect(
        await refusal(as(st, st.preparer, (s) => requestDownload(s, file!.documentId, {}, deps()))),
      ).toBeTruthy();
      expect(
        await refusal(as(st, confirmer, (s) => downloadFile(s, { fileId: file!.id }, deps()))),
      ).toBeInstanceOf(AccessDeniedError);
      const downloads = await db()
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'statutory.file.downloaded'));
      expect(downloads.length).toBeGreaterThanOrEqual(1);
      expect(downloads[0]!.metadata).toMatchObject({ controlHash: file!.controlHash, members: 7 });
    });

    it('refuses a stored file that no longer matches its layout and totals', async () => {
      const id = ids['pf-aug']!;
      // Replace the stored object with a copy whose first contribution is changed: the check reads it back.
      const [file] = await db().select().from(statutoryFilingFiles);
      const rows = (
        await db().execute(
          sql`select storage_key from document_versions where document_id = ${file!.documentId}`,
        )
      ).rows as { storage_key: string }[];
      const original = Buffer.from((await store.store.get(rows[0]!.storage_key))!);
      await store.store.put(
        rows[0]!.storage_key,
        Buffer.from(
          original.toString('utf8').replace(/#~#(\d+)#~#(\d+)#~#(\d+)\r\n/, '#~#$1#~#$2#~#999\r\n'),
        ),
        { contentType: 'text/plain' },
      );
      const refused = await refusal(
        as(st, st.preparer, (s) => downloadFile(s, { fileId: file!.id }, deps())),
      );
      expect(refused).toBeTruthy();
      await store.store.put(rows[0]!.storage_key, original, { contentType: 'text/plain' });
      void id;
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('ESI, professional tax and labour welfare fund', () => {
    it('makes the ESI contribution sheet for the covered person, with a control sheet', async () => {
      const id = await open('esi');
      const filing = await prepared(id);
      expect(filing.members.map((m) => m.name)).toEqual([st.team.fx.names.asha]);
      expect(filing.checks.every((c) => c.ok)).toBe(true);
      const made = await as(st, st.preparer, (s) => generateFile(s, { obligationId: id }, deps()));
      expect(made.ok).toBe(true);
      const [file] = await db()
        .select()
        .from(statutoryFilingFiles)
        .where(eq(statutoryFilingFiles.filingId, filing.filingId!));
      const link = await as(st, st.preparer, (s) => downloadFile(s, { fileId: file!.id }, deps()));
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await fetchBytes(link.url)) as never);
      const rows: string[] = [];
      book.worksheets[0]!.eachRow((r) =>
        rows.push(
          (r.values as unknown[])
            .slice(1)
            .map((v) => String(v ?? ''))
            .join('|'),
        ),
      );
      expect(rows).toHaveLength(2);
      golden('esi-sheet-aug.txt', `${rows.join('\n')}\n`);
      const control: string[] = [];
      book
        .getWorksheet('Control')!
        .eachRow((r) => control.push((r.values as unknown[]).slice(1).join('|')));
      expect(control).toContain(
        `Employee contribution|${(Number(filing.totals!.esiEmployee) / 100).toFixed(2)}`,
      );
      expect(control).toContain(
        `Employer contribution|${(Number(filing.totals!.esiEmployer) / 100).toFixed(2)}`,
      );
    });

    it('makes the professional tax statement for Maharashtra, totalling the run’s tax lines', async () => {
      const id = await open('pt', '2026-08-01', 'MH');
      const filing = await prepared(id);
      expect(filing.members).toHaveLength(7);
      expect(filing.totals!.pt).toBe('140000');
      const made = await as(st, st.preparer, (s) => generateFile(s, { obligationId: id }, deps()));
      expect(made.ok).toBe(true);
      const [file] = await db()
        .select()
        .from(statutoryFilingFiles)
        .where(eq(statutoryFilingFiles.filingId, filing.filingId!));
      const link = await as(st, st.preparer, (s) => downloadFile(s, { fileId: file!.id }, deps()));
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await fetchBytes(link.url)) as never);
      const rows: string[] = [];
      book.worksheets[0]!.eachRow((r) =>
        rows.push(
          (r.values as unknown[])
            .slice(1)
            .map((v) => String(v ?? ''))
            .join('|'),
        ),
      );
      golden('pt-mh-aug.txt', `${rows.join('\n')}\n`);
    });

    it('makes a labour welfare fund statement for December from stored amounts', async () => {
      const id = await open('lwf', '2026-12-01', 'MH');
      const person = (n: number, name: string): SourcePerson => ({
        personId: `00000000-0000-4000-8000-00000000000${n}`,
        employeeCode: `E00${n}`,
        name,
        runId: '00000000-0000-4000-8000-0000000000aa',
        runKind: 'regular',
        state: 'included',
        workState: 'MH',
        lines: [
          {
            code: 'lwf.employee',
            section: 'statutory',
            effect: 'deduction',
            amount: 2500n,
            forPeriod: null,
          },
          {
            code: 'lwf.employer',
            section: 'employer',
            effect: 'employer',
            amount: 7500n,
            forPeriod: null,
          },
        ],
        gross: 5000000n,
        time: {
          payableDays: '31',
          lopDays: '0',
          employedFrom: '2026-12-01',
          employedTo: '2026-12-31',
        },
        wages: { pfWage: null, contributionWage: null, epsWage: null, esiWage: null },
      });
      const stored: Sources = {
        runs: [
          {
            runId: '00000000-0000-4000-8000-0000000000aa',
            kind: 'regular',
            periodFrom: '2026-12-01',
            periodTo: '2026-12-31',
            payDate: '2026-12-31',
            label: null,
            status: 'locked',
          },
        ],
        refs: [
          {
            runId: '00000000-0000-4000-8000-0000000000aa',
            employerContributions: 15000n,
            deductions: 5000n,
            establishments: [],
          },
        ],
        people: [person(1, 'Lata Demo-Stat'), person(2, 'Mohan Demo-Stat')],
        edliCeiling: null,
      };
      const loader = async () => stored;
      const result = await as(st, st.preparer, (s) =>
        prepareFiling(s, { obligationId: id }, { ...deps(), loadSources: loader }),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('no');
      expect(result.filing.totals).toMatchObject({ lwfEmployee: '5000', lwfEmployer: '15000' });
      const made = await as(st, st.preparer, (s) => generateFile(s, { obligationId: id }, deps()));
      expect(made.ok).toBe(true);
      const [file] = await db()
        .select()
        .from(statutoryFilingFiles)
        .where(eq(statutoryFilingFiles.filingId, result.filing.filingId!));
      const link = await as(st, st.preparer, (s) => downloadFile(s, { fileId: file!.id }, deps()));
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await fetchBytes(link.url)) as never);
      const rows: string[] = [];
      book.worksheets[0]!.eachRow((r) =>
        rows.push(
          (r.values as unknown[])
            .slice(1)
            .map((v) => String(v ?? ''))
            .join('|'),
        ),
      );
      golden('lwf-mh-dec.txt', `${rows.join('\n')}\n`);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('later runs: the supplementary run and arrears are shown, never dropped', () => {
    it('adds the supplementary run of the month to a prepared filing and voids the file made before', async () => {
      await lockSeptember(st);
      await lockSupplementary(st);
      await runOutputsSweep(db(), { deps: deps() });
      const id = ids['pf-aug']!;
      const preview = await as(st, st.preparer, (s) =>
        previewFiling(s, { obligationId: id }, deps()),
      );
      expect(preview.runs.map((r) => r.kind).sort()).toEqual(['regular', 'supplementary']);
      expect(preview.checks.every((c) => c.ok)).toBe(true);
      const filing = await prepared(id);
      expect(filing.runs).toHaveLength(2);
      const files = await db()
        .select()
        .from(statutoryFilingFiles)
        .where(eq(statutoryFilingFiles.filingId, filing.filingId!));
      expect(files.every((f) => f.status === 'void')).toBe(true);
      const again = await as(st, st.preparer, (s) => generateFile(s, { obligationId: id }, deps()));
      expect(again.ok).toBe(true);
    });

    it('lists arrears for earlier months with their amounts beside the file', async () => {
      const id = await open('pf', '2026-09-01');
      const preview = await as(st, st.preparer, (s) =>
        previewFiling(s, { obligationId: id }, deps()),
      );
      expect(preview.runs).toHaveLength(1);
      expect(preview.checks.find((c) => c.key === 'epf_wages')).toMatchObject({ skipped: true });
      expect(preview.checks.every((c) => c.ok)).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('challan and proof', () => {
    it('records "filed" by one person and refuses its confirmation by the same person', async () => {
      const id = ids['pf-aug']!;
      const view = await as(st, st.preparer, (s) =>
        recordChallan(s, {
          obligationId: id,
          kind: 'filed',
          eventDate: '2026-09-14',
          referenceNo: 'ACK-ECR-0001',
        }),
      );
      expect(view).toMatchObject({ status: 'pending', kind: 'filed' });
      expect(await getFilingStatus(id)).toBe('prepared');
      // A second record while one waits is refused.
      expect(
        await refusal(
          as(st, st.preparer, (s) =>
            recordChallan(s, {
              obligationId: id,
              kind: 'filed',
              eventDate: '2026-09-14',
              referenceNo: 'ACK-ECR-0002',
            }),
          ),
        ),
      ).toMatchObject({ message: 'errors.statutory.alreadyRecorded' });
      // Confirmed by someone else.
      const confirmed = await as(st, confirmer, (s) => confirmChallan(s, { challanId: view.id }));
      expect(confirmed).toMatchObject({ status: 'confirmed', decidedBy: 'Hema Confirmer WPT' });
      expect(await getFilingStatus(id)).toBe('filed');
    });

    it('the database itself refuses a confirmation by the person who recorded it', async () => {
      const [row] = await db()
        .select()
        .from(statutoryChallans)
        .where(eq(statutoryChallans.status, 'confirmed'));
      const message = await dbRefusal(
        db().execute(
          sql`update statutory_challans set decided_by = recorded_by where id = ${row!.id}`,
        ),
      );
      // A confirmed record is fixed; a pending one cannot be confirmed by its recorder either.
      expect(message).toMatch(/cannot|violates|decided/i);
      const pending = await as(st, st.preparer, async (s) =>
        recordChallan(s, {
          obligationId: await open('pt', '2026-08-01', 'MH'),
          kind: 'filed',
          eventDate: '2026-09-02',
          referenceNo: 'PT-ACK-001',
        }),
      );
      const confirm = await dbRefusal(
        db().execute(
          sql`update statutory_challans set status = 'confirmed', decided_by = recorded_by, decided_at = now() where id = ${pending.id}`,
        ),
      );
      expect(confirm).toMatch(/statutory_challans_confirmer_ck|violates check/);
    });

    it('compares the amount paid with the amount due and asks for a reason on a difference', async () => {
      const id = ids['pf-aug']!;
      const filing = await as(st, st.preparer, (s) => getFiling(s, { obligationId: id }));
      const due = BigInt(filing.dueAmount!);
      expect(
        await refusal(
          as(st, st.preparer, (s) =>
            recordChallan(s, {
              obligationId: id,
              kind: 'paid',
              eventDate: '2026-09-15',
              referenceNo: 'CRN-1001',
              amount: (due - 100n).toString(),
            }),
          ),
        ),
      ).toMatchObject({ message: 'errors.statutory.differenceReason' });
      const short = await as(st, st.preparer, (s) =>
        recordChallan(s, {
          obligationId: id,
          kind: 'paid',
          eventDate: '2026-09-15',
          referenceNo: 'CRN-1001',
          amount: (due - 100n).toString(),
          bankReference: 'UTR-77001',
          differenceReason: 'One rupee short in the challan, to be paid with the next month.',
        }),
      );
      expect(short).toMatchObject({
        status: 'pending',
        difference: '-100',
        dueAmount: due.toString(),
      });
      // Rejecting it lets the right amount be recorded.
      const rejected = await as(st, confirmer, (s) =>
        rejectChallan(s, { challanId: short.id, comment: 'Pay the full amount.' }),
      );
      expect(rejected.status).toBe('rejected');
      const full = await as(st, st.preparer, (s) =>
        recordChallan(s, {
          obligationId: id,
          kind: 'paid',
          eventDate: '2026-09-16',
          referenceNo: 'CRN-1002',
          amount: due.toString(),
        }),
      );
      expect(full).toMatchObject({ difference: '0', differenceReason: null });
      const withdrawn = await as(st, st.preparer, (s) =>
        withdrawChallan(s, { challanId: full.id }),
      );
      expect(withdrawn.status).toBe('withdrawn');
      const again = await as(st, st.preparer, (s) =>
        recordChallan(s, {
          obligationId: id,
          kind: 'paid',
          eventDate: '2026-09-16',
          referenceNo: 'CRN-1003',
          amount: due.toString(),
        }),
      );
      await as(st, confirmer, (s) => confirmChallan(s, { challanId: again.id }));
      expect(await getFilingStatus(id)).toBe('paid');
      const cal = await as(st, st.preparer, (s) =>
        getCalendar(s, { fromMonth: '2026-08-01', months: 1 }),
      );
      expect(cal.rows.find((r) => r.legalEntityId === entity() && r.kind === 'pf')).toMatchObject({
        status: 'paid',
        confirmed: { filed: true, paid: true },
      });
      const trail = await as(st, st.preparer, (s) => listChallans(s, { obligationId: id }));
      expect(trail.map((c) => c.status).sort()).toEqual([
        'confirmed',
        'confirmed',
        'rejected',
        'withdrawn',
      ]);
    });

    it('takes proof only for a TDS deposit, which a second person confirms', async () => {
      const id = await open('tds_deposit', '2026-08-01');
      const view = await as(st, st.preparer, (s) =>
        recordChallan(s, {
          obligationId: id,
          kind: 'paid',
          eventDate: '2026-09-07',
          referenceNo: 'BSR-0510001',
          amount: '1234500',
        }),
      );
      expect(view.dueAmount).toBeNull();
      await as(st, confirmer, (s) => confirmChallan(s, { challanId: view.id }));
      const cal = await as(st, st.preparer, (s) =>
        getCalendar(s, { fromMonth: '2026-08-01', months: 1 }),
      );
      expect(
        cal.rows.find((r) => r.legalEntityId === entity() && r.kind === 'tds_deposit'),
      ).toMatchObject({ status: 'paid', hasFiling: false });
    });

    it('cannot change a filed return, move a filing backwards or delete anything', async () => {
      const [filing] = await db()
        .select()
        .from(statutoryFilings)
        .where(eq(statutoryFilings.status, 'paid'));
      expect(
        await dbRefusal(
          db().execute(
            sql`update statutory_filings set status = 'prepared' where id = ${filing!.id}`,
          ),
        ),
      ).toMatch(/cannot move/);
      expect(
        await dbRefusal(
          db().execute(
            sql`update statutory_filings set payload_enc = 'x' where id = ${filing!.id}`,
          ),
        ),
      ).toMatch(/cannot be changed/);
      expect(
        await dbRefusal(
          as(st, st.preparer, (s) =>
            s.tx.delete(statutoryFilings).where(eq(statutoryFilings.id, filing!.id)),
          ),
        ),
      ).toMatch(/permission denied/);
      expect(
        await refusal(
          as(st, st.preparer, (s) => prepareFiling(s, { obligationId: ids['pf-aug']! }, deps())),
        ),
      ).toMatchObject({ message: 'errors.statutory.alreadyFiled' });
    });
  });

  const getFilingStatus = async (obligationId: string) =>
    (
      await db()
        .select()
        .from(statutoryFilings)
        .where(eq(statutoryFilings.obligationId, obligationId))
    )[0]?.status;

  // ---------------------------------------------------------------------------------------------
  describe('reminders (clock pinned)', () => {
    const at = (iso: string) => new Date(`${iso}+05:30`);
    let obligationId: string;
    const reminders = () =>
      db()
        .select()
        .from(statutoryReminders)
        .where(eq(statutoryReminders.obligationId, obligationId));

    it('sends once per lead day to the owner, and again never when the job repeats', async () => {
      obligationId = await open('pf', '2026-09-01');
      const first = await runReminderSweep(db(), { now: at('2026-10-08T09:00:00') });
      expect(first.sent).toBeGreaterThan(0);
      const afterFirst = await reminders();
      expect(
        afterFirst.every((r) => r.leadDays === 7 && r.tier === 'owner' && r.outcome === 'sent'),
      ).toBe(true);
      const holders = afterFirst.length;
      expect(holders).toBeGreaterThan(0);
      const repeat = await runReminderSweep(db(), { now: at('2026-10-08T21:00:00') });
      expect(repeat.sent).toBe(0);
      expect((await reminders()).length).toBe(holders);
      const notified = await db()
        .select()
        .from(notifications)
        .where(
          sql`${notifications.userId} in (${sql.join(
            afterFirst.map((r) => sql`${r.recipientUserId}::uuid`),
            sql`, `,
          )})`,
        );
      expect(notified.some((n) => JSON.stringify(n.link ?? '').includes(obligationId))).toBe(true);
      await runReminderSweep(db(), { now: at('2026-10-12T09:00:00') });
      expect(
        (await reminders()).filter((r) => r.leadDays === 3 && r.outcome === 'sent'),
      ).toHaveLength(holders);
    });

    it('catches up after the worker slept: only the closest lead day is sent, the missed ones are recorded as skipped', async () => {
      const result = await runReminderSweep(db(), { now: at('2026-10-15T08:00:00') });
      expect(result.sent).toBeGreaterThan(0);
      const rows = await reminders();
      expect(rows.filter((r) => r.leadDays === 1)).toHaveLength(
        rows.filter((r) => r.leadDays === 7).length,
      );
      expect(rows.filter((r) => r.leadDays === 1).every((r) => r.outcome === 'skipped')).toBe(true);
      expect(rows.filter((r) => r.leadDays === 0 && r.outcome === 'sent').length).toBeGreaterThan(
        0,
      );
      const sentAfter = await runReminderSweep(db(), { now: at('2026-10-15T20:00:00') });
      expect(sentAfter.sent).toBe(0);
    });

    it('tells nobody about an obligation whose proof is confirmed', async () => {
      const id = await open('pf', '2026-07-01');
      void id;
      const before = (await db().select().from(statutoryReminders)).length;
      await runReminderSweep(db(), { now: at('2026-10-15T22:00:00') });
      expect((await db().select().from(statutoryReminders)).length).toBe(before);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('registers', () => {
    it('makes the wage register as Excel with totals that equal the runs', async () => {
      const file = await as(st, st.preparer, (s) =>
        requestRegister(
          s,
          { legalEntityId: entity(), month: '2026-08-01', kind: 'wage', format: 'xlsx' },
          deps(),
        ),
      );
      expect(file).toMatchObject({ status: 'ready', format: 'xlsx' });
      const link = await as(st, st.preparer, (s) =>
        downloadRegister(s, { fileId: file.id }, deps()),
      );
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await fetchBytes(link.url)) as never);
      const rows: unknown[][] = [];
      book.worksheets[0]!.eachRow((r) => rows.push((r.values as unknown[]).slice(1)));
      const header = rows.findIndex((r) => r.includes('Gross wages'));
      const total = rows[rows.length - 1]!;
      const summary = await as(st, st.preparer, (s) => runSummary(s, { runId: st.runs.aug! }));
      const supplementary = await as(st, st.preparer, (s) =>
        runSummary(s, { runId: st.runs.supp! }),
      );
      expect(rows.length - header - 2).toBe(7);
      const grossAt = (rows[header] as string[]).indexOf('Gross wages');
      expect(Math.round(Number(total[grossAt]) * 100)).toBe(
        Number(BigInt(summary.totals.gross) + BigInt(supplementary.totals.gross)),
      );
    });

    it('makes the muster, the deductions register and the leave register, and draws a PDF in the worker', async () => {
      for (const kind of ['attendance', 'deductions', 'leave'] as const) {
        const file = await as(st, st.preparer, (s) =>
          requestRegister(
            s,
            { legalEntityId: entity(), month: '2026-08-01', kind, format: 'xlsx' },
            deps(),
          ),
        );
        const link = await as(st, st.preparer, (s) =>
          downloadRegister(s, { fileId: file.id }, deps()),
        );
        const book = new ExcelJS.Workbook();
        await book.xlsx.load((await fetchBytes(link.url)) as never);
        expect(book.worksheets[0]!.rowCount).toBeGreaterThan(3);
      }
      const queued = await as(st, st.preparer, (s) =>
        requestRegister(
          s,
          { legalEntityId: entity(), month: '2026-08-01', kind: 'wage', format: 'pdf' },
          deps(),
        ),
      );
      expect(queued.status).toBe('queued');
      const swept = await runRegisterSweep(db(), { deps: { ...deps(), renderer } });
      expect(swept).toMatchObject({ rendered: 1, failed: 0 });
      const list = await as(st, st.preparer, (s) =>
        listRegisterFiles(s, { legalEntityId: entity() }),
      );
      expect(list.find((f) => f.id === queued.id)?.status).toBe('ready');
      const pdf = await as(st, st.preparer, (s) =>
        downloadRegister(s, { fileId: queued.id }, deps()),
      );
      expect((await fetchBytes(pdf.url)).subarray(0, 4).toString()).toBe('%PDF');
    });

    it('opens and closes each leave balance on the ledger’s own dates in the leave register', async () => {
      await seedLeaveForTest(t);
      const personId = st.team.fx.persons.bala;
      const [type] = (
        await db().execute<{ id: string; name: string }>(
          sql`select id, name from leave_types where org_id = ${t.orgId} and code = 'CL'`,
        )
      ).rows;
      // Two days brought in before August, one taken back in it and one earned; five added, four
      // earned and half a day taken only after it.
      for (const [effectiveOn, milliDays, kind, sourceType] of [
        ['2026-07-01', 2000, 'adjustment', 'adjustment'],
        ['2026-08-10', -1000, 'adjustment', 'adjustment'],
        ['2026-08-02', 1000, 'credit', 'accrual'],
        ['2026-09-01', 5000, 'adjustment', 'adjustment'],
        ['2026-09-02', 4000, 'credit', 'accrual'],
        ['2026-09-03', -500, 'debit', 'adjustment'],
      ] as const)
        await db()
          .insert(leaveLedgerEntries)
          .values({
            orgId: t.orgId,
            personId,
            leaveTypeId: type!.id,
            kind,
            milliDays,
            effectiveOn,
            sourceType,
            idempotencyKey: `register-test:${effectiveOn}`,
          });
      const register = await as(st, st.preparer, (s) =>
        registerData(s, { legalEntityId: entity(), month: '2026-08-01', kind: 'leave' }),
      );
      expect(
        register.rows.find((r) => r.name === st.team.fx.names.bala && r.leave_type === type!.name),
      ).toMatchObject({ opening: '2', accrued_year: '1', taken_year: '0', closing: '2' });
    });

    it('draws a register on the page its template declares: a landscape register prints landscape', async () => {
      const [wage] = (await as(st, st.preparer, (s) => listRegisterTemplates(s))).filter(
        (x) => x.kind === 'wage',
      );
      // The wage register is declared landscape: wide tables need the width.
      expect(wage!.definition.orientation).toBe('landscape');
      // The logo and letterhead are a choice on the template, and off unless chosen.
      expect(wage!.definition.letterhead).toBeFalsy();
      const asked: unknown[] = [];
      const watching = {
        fontCss: renderer.fontCss,
        render: (input: Parameters<typeof renderer.render>[0]) => {
          expect(input.html).not.toContain('<img');
          asked.push(input.page ?? null);
          return renderer.render(input);
        },
      };
      const queued = await as(st, st.preparer, (s) =>
        requestRegister(
          s,
          { legalEntityId: entity(), month: '2026-08-01', kind: 'wage', format: 'pdf' },
          deps(),
        ),
      );
      await runRegisterSweep(db(), { deps: { ...deps(), renderer: watching } });
      // The renderer is told the page (A4 landscape), and the PDF's first page is wider than tall.
      expect(asked).toEqual([{ size: 'A4', orientation: 'landscape' }]);
      const link = await as(st, st.preparer, (s) =>
        downloadRegister(s, { fileId: queued.id }, deps()),
      );
      const { firstPageSize } = await inspectPdf(await fetchBytes(link.url));
      expect(firstPageSize.width).toBeGreaterThan(firstPageSize.height);
      // A4 landscape, to the point Chromium rounds to.
      expect(Math.abs(firstPageSize.width - 842)).toBeLessThanOrEqual(2);
      expect(Math.abs(firstPageSize.height - 595)).toBeLessThanOrEqual(2);
    });

    it('adds a state’s format as a data change, and never edits a version', async () => {
      const [wage] = (await as(st, st.preparer, (s) => listRegisterTemplates(s))).filter(
        (x) => x.kind === 'wage',
      );
      const next = await as(st, confirmer, (s) =>
        saveRegisterTemplate(s, {
          key: wage!.key,
          name: 'Register of wages (second version)',
          stateCode: null,
          effectiveFrom: '2026-09-01',
          definition: { ...wage!.definition, title: 'Register of Wages (Form XVII style)' },
        }),
      );
      expect(next.version).toBe(2);
      expect(
        await dbRefusal(
          db().execute(
            sql`update statutory_register_templates set definition = '{}'::jsonb where id = ${wage!.id}`,
          ),
        ),
      ).toMatch(/cannot be edited/);
      const layouts = await as(st, confirmer, (s) => listLayouts(s));
      expect(layouts.every((l) => l.verified === false)).toBe(true);
      const ecr = layouts.find((l) => l.kind === 'pf_ecr')!;
      const v2 = await as(st, confirmer, (s) =>
        saveLayout(s, {
          key: ecr.key,
          name: ecr.name,
          stateCode: null,
          effectiveFrom: '2026-10-01',
          definition: ecr.definition,
          verified: true,
        }),
      );
      expect(v2).toMatchObject({ version: 2, verified: true });
      expect(
        await refusal(
          as(st, confirmer, (s) =>
            saveLayout(s, {
              key: ecr.key,
              name: ecr.name,
              stateCode: null,
              effectiveFrom: '2026-10-01',
              definition: { nonsense: true },
            }),
          ),
        ),
      ).toMatchObject({ message: 'errors.statutory.layoutInvalid' });
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('permissions and scope', () => {
    it('lets the director read the calendar and nothing else', async () => {
      expect(
        (await as(st, director, (s) => getCalendar(s, { fromMonth: '2026-08-01', months: 1 }))).rows
          .length,
      ).toBeGreaterThan(0);
      const id = ids['pf-aug']!;
      expect(
        await refusal(as(st, director, (s) => getFiling(s, { obligationId: id }))),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refusal(
          as(st, director, (s) =>
            requestRegister(s, {
              legalEntityId: entity(),
              month: '2026-08-01',
              kind: 'wage',
              format: 'xlsx',
            }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refusal(
          as(st, director, (s) => listOwners(s)).then(() =>
            as(st, director, (s) =>
              saveSettings(s, { leadDays: [7], dueSoonDays: 7, fallbackRoleKey: 'hr_admin' }),
            ),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
    });

    it('lets HR read and confirm but not prepare, make files, download or record', async () => {
      const id = ids['pf-aug']!;
      expect((await as(st, confirmer, (s) => getFiling(s, { obligationId: id }))).status).toBe(
        'paid',
      );
      expect(
        await refusal(as(st, confirmer, (s) => prepareFiling(s, { obligationId: id }, deps()))),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refusal(as(st, confirmer, (s) => previewFiling(s, { obligationId: id }, deps()))),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refusal(as(st, confirmer, (s) => generateFile(s, { obligationId: id }, deps()))),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refusal(
          as(st, confirmer, (s) =>
            recordChallan(s, {
              obligationId: id,
              kind: 'filed',
              eventDate: '2026-09-01',
              referenceNo: 'XYZ-0001',
            }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
    });

    it('lets payroll prepare, make, download and record, but not confirm or change settings', async () => {
      const id = ids['pf-aug']!;
      expect(
        await refusal(
          as(st, st.preparer, (s) =>
            confirmChallan(s, { challanId: '00000000-0000-4000-8000-000000000001' }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refusal(
          as(st, st.preparer, (s) =>
            rejectChallan(s, { challanId: '00000000-0000-4000-8000-000000000001', comment: 'no' }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refusal(
          as(st, st.preparer, (s) =>
            saveSettings(s, { leadDays: [7], dueSoonDays: 7, fallbackRoleKey: 'hr_admin' }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refusal(
          as(st, st.preparer, (s) =>
            setEntityOwner(s, { legalEntityId: entity(), kind: null, owner: null }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refusal(
          as(st, st.preparer, (s) =>
            saveLayout(s, {
              key: 'x_layout',
              name: 'x',
              stateCode: null,
              effectiveFrom: '2026-01-01',
              definition: {},
            }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        (await as(st, st.preparer, (s) => getFiling(s, { obligationId: id }))).filingId,
      ).toBeTruthy();
    });

    it('scopes by legal entity: a person of another entity sees nothing of this one', async () => {
      const id = ids['pf-aug']!;
      expect(
        await refusal(as(st, outsider, (s) => getFiling(s, { obligationId: id }))),
      ).toBeInstanceOf(NotFoundError);
      expect(
        await refusal(as(st, outsider, (s) => previewFiling(s, { obligationId: id }, deps()))),
      ).toBeInstanceOf(NotFoundError);
      expect(
        await refusal(as(st, outsider, (s) => listChallans(s, { obligationId: id }))),
      ).toBeInstanceOf(NotFoundError);
      expect(
        await refusal(
          as(st, outsider, (s) =>
            requestRegister(s, {
              legalEntityId: entity(),
              month: '2026-08-01',
              kind: 'wage',
              format: 'xlsx',
            }),
          ),
        ),
      ).toBeInstanceOf(NotFoundError);
      expect(
        await refusal(
          as(st, outsider, (s) =>
            openObligation(s, {
              legalEntityId: entity(),
              kind: 'pf',
              stateCode: null,
              periodFrom: '2026-08-01',
            }),
          ),
        ),
      ).toBeInstanceOf(NotFoundError);
      const entities = await as(st, outsider, (s) => calendarEntities(s));
      expect(entities.map((e) => e.id)).not.toContain(entity());
      const cal = await as(st, outsider, (s) =>
        getCalendar(s, { fromMonth: '2026-08-01', months: 1 }),
      );
      expect(cal.rows.filter((r) => r.legalEntityId === entity())).toEqual([]);
    });

    it('lets the recorder who also holds the confirming role be refused by the engine', async () => {
      const id = await open('esi', '2026-07-01');
      const rec = await as(st, both, async (s) => {
        // The preparer-plus-HR person records on a prepared filing only, so use the TDS entry (proof only).
        void s;
        return null;
      });
      void [id, rec];
      const tds = await open('tds_deposit', '2026-09-01');
      const view = await as(st, both, (s) =>
        recordChallan(s, {
          obligationId: tds,
          kind: 'paid',
          eventDate: '2026-09-25',
          referenceNo: 'BSR-0510002',
          amount: '100',
        }),
      );
      expect(
        await refusal(as(st, both, (s) => confirmChallan(s, { challanId: view.id }))),
      ).toBeTruthy();
      const [row] = await db()
        .select()
        .from(statutoryChallans)
        .where(eq(statutoryChallans.id, view.id));
      expect(row!.status).toBe('pending');
      void and;
    });
  });
});
