import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { and, eq } from '@solarhr/db/orm';
import {
  auditLog,
  employmentDetails,
  employments,
  legalEntities,
  orgs,
  people,
  positions,
  positionVersions,
  roleAssignments,
} from '@solarhr/db';
import { withScope, type Actor, type ScopedSession } from '@solarhr/core';
import { requestDownload } from '@solarhr/core/documents';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  addEmployeeLogin,
  createTeamFixture,
  grantRole,
  ist,
  pinClocks,
  seedHomeForTest,
  type TeamFixture,
} from '@solarhr/module-home/testing';
import {
  downloadExport,
  listMyExports,
  loadDashboard,
  PDF_MAX_ROWS,
  registerReport,
  requestExport,
  unregisterReport,
  runExportSweep,
  runReport,
  type ReportResult,
} from '@solarhr/module-reports';
import { seedReports } from '@solarhr/module-reports/seed';
import { EXIT_END_REASON } from '@solarhr/module-offboarding';
import { EXIT_END_MARKER } from '@solarhr/module-people/reports';
import '../report-catalogue';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
const DAY = '2026-12-01';
const NOW = ist(DAY, '10:00');
const ID = '00000000-0000-4000-8000-000000000001';
/** Full numbers the seeds invent; none may appear in anything a report returns or writes. */
const FULL_NUMBERS = /ZZZP[A-Z]\d{4}[A-Z]|9999 ?0000 ?\d{4}|1000000000\d\d|000555\d{6}/;

describe.skipIf(!gate.available)('reports and dashboards (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let lead: Actor;
  let hr: Actor;
  let hrexec: Actor;
  let director: Actor;
  let payroll: Actor;
  let admin: Actor;
  let objects: TestObjectStore;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedHomeForTest(t);
    await seedReports(t.client.db, t.orgId);
    pinClocks(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'RPT' });
    lead = await addEmployeeLogin(t, {
      name: fx.names.lead,
      personId: fx.persons.lead,
      roleKey: 'hiring_manager',
    });
    hr = await t.actor('hradmin');
    hrexec = await t.actor('hrexec');
    director = await t.actor('director');
    payroll = await t.actor('payroll');
    admin = await t.actor('admin');
    objects = await createTestObjectStore();
  }, 300_000);
  afterAll(async () => {
    pinClocks(null);
    await objects?.cleanup();
    await t?.drop();
  });

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const run = (actor: Actor, id: string, filters: Record<string, string> = {}) =>
    as(actor, (s) => runReport(s, { id, filters }, { now: NOW }));
  const names = (report: ReportResult) => report.rows.map((r) => r.name as string).sort();
  const teamNamesOf = (...keys: (keyof TeamFixture['names'])[]) =>
    keys.map((k) => fx.names[k]).sort();
  const sheetRows = async (base64: string) => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(base64, 'base64') as never);
    const rows: string[][] = [];
    book.worksheets[0]!.eachRow((row) => {
      rows.push((row.values as unknown[]).slice(1).map((v) => (v == null ? '' : String(v))));
    });
    return rows;
  };
  const audits = (action: string) =>
    t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, t.orgId), eq(auditLog.action, action)));

  describe('scope', () => {
    it('gives two viewers different rows and totals', async () => {
      const all = await run(hr, 'people.headcount');
      const mine = await run(lead, 'people.headcount');
      expect(names(mine)).toEqual(teamNamesOf('lead', 'asha', 'bala', 'chetan'));
      expect(all.rows.length).toBeGreaterThan(mine.rows.length);
      expect(names(all)).toEqual(expect.arrayContaining(teamNamesOf('director', 'head', 'dev')));

      const total = (r: ReportResult) => r.rows.find((row) => row.group === 'All')!;
      expect(total(await run(hr, 'attrition.rates')).closing).toBe(all.rows.length);
      expect(total(await run(lead, 'attrition.rates')).closing).toBe(4);

      const hrDays = await run(hr, 'attendance.summary');
      const leadDays = await run(lead, 'attendance.summary');
      expect(names(leadDays)).toEqual(teamNamesOf('asha', 'bala', 'chetan'));
      expect(hrDays.rows.length).toBeGreaterThan(leadDays.rows.length);
    });

    it('cannot be widened by a filter or an id', async () => {
      const [other] = await t.client.db
        .select({ id: legalEntities.id })
        .from(legalEntities)
        .where(eq(legalEntities.code, 'DHE'));
      await expect(run(lead, 'people.headcount', { entity: other!.id })).rejects.toMatchObject({
        code: 'errors.reports.filter',
      });
      // HR may use it: the entity is one of theirs.
      expect(
        (await run(hr, 'people.headcount', { entity: other!.id })).rows.length,
      ).toBeGreaterThan(0);
      await expect(
        run(lead, 'people.headcount', { personId: fx.persons.dev }),
      ).rejects.toMatchObject({ code: 'errors.reports.filter' });
      // A document right that reaches a whole department does not open the documents list.
      for (const id of [
        'people.records',
        'people.documents_expiring',
        'approvals.pending',
        'payroll.runs',
        'payroll.cost',
      ])
        await expect(run(lead, id)).rejects.toMatchObject({ code: 'errors.core.accessDenied' });
      await expect(run(await t.actor('employee'), 'people.headcount')).rejects.toMatchObject({
        code: 'errors.core.accessDenied',
      });
    });
  });

  it('reads the same end reason offboarding writes, so a rehire is not taken for a transfer', () => {
    expect(EXIT_END_MARKER).toBe(EXIT_END_REASON);
  });

  describe('masking and columns', () => {
    it('keeps identifiers masked on screen, in Excel and in the PDF', async () => {
      const report = await run(hr, 'people.records');
      const pans = report.rows.flatMap((r) => (r.pan ? [String(r.pan)] : []));
      expect(pans.length).toBeGreaterThan(0);
      for (const pan of pans) expect(pan).toMatch(/^X{6}\w{4}$/);
      expect(JSON.stringify(report.rows)).not.toMatch(FULL_NUMBERS);

      const out = await as(hr, (s) =>
        requestExport(s, { id: 'people.records', format: 'xlsx' }, { now: NOW }),
      );
      if (out.kind !== 'file') throw new Error('expected a direct file');
      const cells = (await sheetRows(out.base64)).flat().join('\n');
      expect(cells).toContain(pans[0]!);
      expect(cells).not.toMatch(FULL_NUMBERS);
    });

    it('leaves pay columns out for a viewer who may not see pay, on screen and in the file', async () => {
      const keys = (r: ReportResult) => r.columns.map((c) => c.key);
      expect(keys(await run(payroll, 'payroll.runs'))).toEqual(
        expect.arrayContaining(['gross', 'net', 'netChange']),
      );
      const without = await run(hrexec, 'payroll.runs');
      expect(keys(without)).toEqual([
        'periodFrom',
        'entity',
        'group',
        'kind',
        'status',
        'payDate',
        'people',
      ]);
      const out = await as(hrexec, (s) =>
        requestExport(s, { id: 'payroll.runs', format: 'xlsx' }, { now: NOW }),
      );
      if (out.kind !== 'file') throw new Error('expected a direct file');
      expect((await sheetRows(out.base64))[0]).toEqual(without.columns.map((c) => c.header));
      // The cost report is not the payroll role's to open at all.
      await expect(run(payroll, 'payroll.cost')).rejects.toMatchObject({
        code: 'errors.core.accessDenied',
      });
    });
  });

  describe('export', () => {
    it('downloads a small Excel file at once, with the screen’s rows, and records who took it', async () => {
      const screen = await run(hrexec, 'people.headcount', { asOf: DAY });
      const out = await as(hrexec, (s) =>
        requestExport(
          s,
          { id: 'people.headcount', filters: { asOf: DAY }, format: 'xlsx' },
          { now: NOW },
        ),
      );
      if (out.kind !== 'file') throw new Error('expected a direct file');
      expect(out.fileName).toBe(`people-headcount-${DAY}.xlsx`);
      const rows = await sheetRows(out.base64);
      expect(rows[0]).toEqual(screen.columns.map((c) => c.header));
      expect(rows.length - 1).toBe(screen.rows.length);

      const entry = (await audits('reports.export')).find(
        (a) =>
          a.actorUserId === hrexec.userId &&
          (a.metadata as { reportId?: string }).reportId === 'people.headcount',
      );
      expect(entry?.metadata).toMatchObject({
        reportId: 'people.headcount',
        format: 'xlsx',
        filters: { asOf: DAY },
        rows: screen.rows.length,
        delivery: 'download',
      });
    });

    it('makes a PDF in the worker, for the requester alone, until it expires', async () => {
      const asked = await as(hr, (s) =>
        requestExport(s, { id: 'people.headcount', format: 'pdf' }, { now: NOW }),
      );
      if (asked.kind !== 'queued') throw new Error('expected a queued file');
      // A worker with no browser leaves the PDF waiting.
      expect(
        await runExportSweep(t.client.db, { deps: { store: objects.store }, now: NOW }),
      ).toMatchObject({
        made: 0,
      });
      let html = '';
      const renderer = {
        fontCss: '',
        render: async (input: { html: string }) => {
          html = input.html;
          return Buffer.from('%PDF-1.7\n%demo\n');
        },
      };
      expect(
        await runExportSweep(t.client.db, { deps: { store: objects.store, renderer }, now: NOW }),
      ).toMatchObject({ made: 1, failed: 0 });
      expect(html).toContain('Headcount');
      expect(html).toContain(fx.names.asha);

      const [mine] = await as(hr, (s) => listMyExports(s, { now: NOW }));
      expect(mine).toMatchObject({ id: asked.exportId, status: 'ready', rows: asked.rows });
      const link = await as(hr, (s) =>
        downloadExport(s, { id: asked.exportId }, { now: NOW, deps: { store: objects.store } }),
      );
      expect(link.fileName).toBe(`people-headcount-${DAY}.pdf`);
      expect(link.url).toBeTruthy();

      // Nobody else: not by this module's read, not by the document store's own.
      for (const other of [hrexec, director, admin]) {
        await expect(
          as(other, (s) =>
            downloadExport(s, { id: asked.exportId }, { deps: { store: objects.store } }),
          ),
        ).rejects.toMatchObject({ code: 'errors.core.notFound' });
        expect((await as(other, (s) => listMyExports(s))).map((e) => e.id)).not.toContain(
          asked.exportId,
        );
      }
      const { rows: stored } = await t.client.pool.query<{ document_id: string }>(
        'select document_id from report_exports where id = $1',
        [asked.exportId],
      );
      await expect(
        as(admin, (s) => requestDownload(s, stored[0]!.document_id, {}, { store: objects.store })),
      ).rejects.toMatchObject({ name: 'AccessDeniedError' });

      const made = (await audits('reports.export')).find((a) => a.entityId === asked.exportId);
      expect(made?.actorUserId).toBe(hr.userId);
      expect(made?.metadata).toMatchObject({ format: 'pdf', delivery: 'worker', rows: asked.rows });
      expect((await audits('reports.export.requested')).map((a) => a.entityId)).toContain(
        asked.exportId,
      );
      expect((await audits('reports.export.downloaded')).map((a) => a.entityId)).toContain(
        asked.exportId,
      );

      const later = new Date(NOW.getTime() + 8 * 86_400_000);
      expect(
        await runExportSweep(t.client.db, { deps: { store: objects.store }, now: later }),
      ).toMatchObject({ expired: 1 });
      await expect(
        as(hr, (s) =>
          downloadExport(s, { id: asked.exportId }, { now: later, deps: { store: objects.store } }),
        ),
      ).rejects.toMatchObject({ code: 'errors.reports.expired' });
    });

    it('sends an Excel file over the direct limit through the worker', async () => {
      const asked = await as(hr, (s) =>
        requestExport(s, { id: 'people.headcount', format: 'xlsx' }, { now: NOW, directLimit: 2 }),
      );
      expect(asked.kind).toBe('queued');
      expect(
        await runExportSweep(t.client.db, { deps: { store: objects.store }, now: NOW }),
      ).toMatchObject({
        made: 1,
      });
    });

    it('does not hand out a file once the requester’s rights have changed', async () => {
      const asked = await as(hrexec, (s) =>
        requestExport(s, { id: 'people.headcount', format: 'xlsx' }, { now: NOW, directLimit: 0 }),
      );
      if (asked.kind !== 'queued') throw new Error('expected a queued file');
      expect(
        await runExportSweep(t.client.db, { deps: { store: objects.store }, now: NOW }),
      ).toMatchObject({ made: 1 });
      const take = async () =>
        as(await t.actor('hrexec'), (s) =>
          downloadExport(s, { id: asked.exportId }, { now: NOW, deps: { store: objects.store } }),
        );
      await expect(take()).resolves.toMatchObject({ fileName: `people-headcount-${DAY}.xlsx` });
      await grantRole(t, 'hrexec', 'payroll');
      try {
        await expect(take()).rejects.toMatchObject({ code: 'errors.reports.rightsChanged' });
      } finally {
        await t.client.db
          .delete(roleAssignments)
          .where(
            and(
              eq(roleAssignments.userId, hrexec.userId!),
              eq(roleAssignments.roleId, t.id('role:payroll')),
            ),
          );
      }
      await expect(take()).resolves.toBeDefined();
    });

    it('makes nothing for someone who has lost the role since asking', async () => {
      const asked = await as(lead, (s) =>
        requestExport(s, { id: 'people.headcount', format: 'xlsx' }, { now: NOW, directLimit: 0 }),
      );
      if (asked.kind !== 'queued') throw new Error('expected a queued file');
      const roles = await t.client.db
        .select()
        .from(roleAssignments)
        .where(eq(roleAssignments.userId, lead.userId!));
      await t.client.db.delete(roleAssignments).where(eq(roleAssignments.userId, lead.userId!));
      try {
        expect(
          await runExportSweep(t.client.db, { deps: { store: objects.store }, now: NOW }),
        ).toMatchObject({
          made: 0,
          failed: 1,
        });
      } finally {
        await t.client.db.insert(roleAssignments).values(roles);
      }
    });
  });

  it('draws the largest PDF it allows through the worker, and refuses a row more', async () => {
    let size = PDF_MAX_ROWS;
    registerReport({
      id: 'test.large',
      title: 'Large test list',
      note: 'Invented rows.',
      group: 'people',
      anyOf: ['reports.report.read'],
      filters: [],
      columns: Array.from({ length: 11 }, (_, i) => ({
        key: `c${i}`,
        header: `Column ${i}`,
        type: 'text' as const,
      })),
      rows: async () =>
        Array.from({ length: size }, (_, row) =>
          Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`c${i}`, `Row ${row} value`])),
        ),
    });
    const renderer = createChromiumPdfRenderer();
    try {
      const asked = await as(hr, (s) =>
        requestExport(s, { id: 'test.large', format: 'pdf' }, { now: NOW }),
      );
      expect(asked).toMatchObject({ kind: 'queued', rows: PDF_MAX_ROWS });
      let bytes = 0;
      const measured = {
        fontCss: renderer.fontCss,
        render: async (input: { html: string; footerLeft?: string }) => {
          const pdf = await renderer.render(input);
          bytes = pdf.length;
          return pdf;
        },
      };
      const started = Date.now();
      expect(
        await runExportSweep(t.client.db, {
          deps: { store: objects.store, renderer: measured },
          now: NOW,
        }),
      ).toMatchObject({ made: 1, failed: 0 });
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      // Read from the run's page (a note) and quoted in the hand-off note.
      const line = `${PDF_MAX_ROWS} rows x 11 columns: ${seconds} s, ${Math.round(bytes / 1024)} KB`;
      process.stdout.write(
        process.env.GITHUB_ACTIONS ? `::notice title=report-pdf::${line}\n` : `${line}\n`,
      );
      size = PDF_MAX_ROWS + 1;
      await expect(
        as(hr, (s) => requestExport(s, { id: 'test.large', format: 'pdf' }, { now: NOW })),
      ).rejects.toMatchObject({ code: 'errors.reports.tooLarge' });
    } finally {
      await renderer.close();
      unregisterReport('test.large');
    }
  }, 240_000);

  describe('dashboards', () => {
    it('shows numbers that are each the size or sum of the list they open', async () => {
      for (const [actor, key] of [
        [hr, 'hr'],
        [director, 'director'],
        [lead, 'manager'],
        [payroll, 'payroll'],
      ] as const) {
        const view = await as(actor, (s) => loadDashboard(s, { key }, { now: NOW }));
        expect(view.tiles.length).toBeGreaterThan(2);
        for (const tile of view.tiles) {
          const report = await run(actor, tile.report, tile.filters);
          if (tile.type === 'integer' && tile.id !== 'leaversYear' && tile.id !== 'peoplePaid')
            expect([tile.id, tile.value]).toEqual([tile.id, report.rows.length]);
        }
      }
    });

    it('counts a manager’s own team only, and refuses another role’s dashboard', async () => {
      const view = await as(lead, (s) => loadDashboard(s, { key: 'manager' }, { now: NOW }));
      expect(view.tiles.find((x) => x.id === 'teamSize')?.value).toBe(4);
      await expect(as(lead, (s) => loadDashboard(s, { key: 'hr' }))).rejects.toMatchObject({
        code: 'errors.core.accessDenied',
      });
      await expect(as(hr, (s) => loadDashboard(s, { key: 'director' }))).rejects.toMatchObject({
        code: 'errors.core.accessDenied',
      });
    });

    it('holds a place for the hiring funnel without computing it', async () => {
      const view = await as(hr, (s) => loadDashboard(s, { key: 'hr' }, { now: NOW }));
      expect(view.slots).toEqual([{ id: 'hiringFunnel', ready: false }]);
    });
  });

  describe('procedures', () => {
    const contextFor = (session: SessionUser | null): Context => ({
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async () => session,
      request: { requestId: 'test-request', ipAddress: '10.6.6.6' },
    });
    const caller = (userId: string | null) =>
      createCaller(
        contextFor(
          userId ? { userId, orgId: t.orgId, userType: 'staff', twoFactorEnabled: true } : null,
        ),
      );
    const calls: Record<string, (c: ReturnType<typeof caller>) => Promise<unknown>> = {
      list: (c) => c.reports.list(),
      run: (c) => c.reports.run({ id: 'people.headcount' }),
      export: (c) => c.reports.export({ id: 'people.headcount', format: 'xlsx' }),
      exports: (c) => c.reports.exports(),
      download: (c) => c.reports.download({ id: ID }),
      dashboards: (c) => c.reports.dashboards(),
      dashboard: (c) => c.reports.dashboard({ key: 'hr' }),
    };
    const code = async (promise: Promise<unknown>) => {
      try {
        await promise;
        return 'OK';
      } catch (error) {
        return error instanceof TRPCError ? error.code : 'ERROR';
      }
    };

    it('covers every procedure of the router', () => {
      const all = Object.keys(appRouter._def.procedures)
        .filter((p) => p.startsWith('reports.'))
        .map((p) => p.slice('reports.'.length));
      expect(all.sort()).toEqual(Object.keys(calls).sort());
    });

    it.each(Object.keys(calls))(
      'refuses %s signed out and without the permission',
      async (name) => {
        expect(await code(calls[name]!(caller(null)))).toBe('UNAUTHORIZED');
        expect(await code(calls[name]!(caller(t.userId('employee'))))).toBe('FORBIDDEN');
        expect(await code(calls[name]!(caller(t.userId('interviewer'))))).toBe('FORBIDDEN');
      },
    );

    it('answers a role that holds it', async () => {
      const c = caller(t.userId('hradmin'));
      expect((await c.reports.list()).map((r) => r.id)).toEqual(
        expect.arrayContaining(['people.headcount', 'attrition.rates', 'leave.balances']),
      );
      expect((await c.reports.run({ id: 'people.headcount' })).total).toBeGreaterThan(0);
      expect(await c.reports.dashboards()).toEqual(['hr']);
      expect(await code(c.reports.download({ id: ID }))).toBe('NOT_FOUND');
    });
  });

  describe('queries', () => {
    /** Counts the statements sent to the database while `work` runs. */
    async function countQueries(work: () => Promise<unknown>): Promise<number> {
      const original = pg.Client.prototype.query;
      let count = 0;
      pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
        count += 1;
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof original;
      try {
        await work();
      } finally {
        pg.Client.prototype.query = original;
      }
      return count;
    }

    const REPORTS = [
      'people.headcount',
      'people.records',
      'people.documents_expiring',
      'attrition.movement',
      'attrition.rates',
      'attrition.retention',
      'org.vacancies',
      'leave.balances',
      'leave.requests',
      'payroll.runs',
    ];

    it('do not grow with the number of people', async () => {
      const measure = async () => {
        const out: Record<string, number> = {};
        for (const id of REPORTS) out[id] = await countQueries(() => run(hr, id));
        return out;
      };
      const before = await measure();
      for (const id of REPORTS) expect(before[id]).toBeGreaterThan(3);
      await addPeople(12);
      expect(await measure()).toEqual(before);
    });

    async function addPeople(count: number) {
      const db = t.client.db;
      const [seat] = await db
        .select()
        .from(positionVersions)
        .where(eq(positionVersions.positionId, fx.seats.asha));
      for (let i = 0; i < count; i += 1) {
        const [position] = await db
          .insert(positions)
          .values({ orgId: t.orgId, code: `RPT-X${i}` })
          .returning({ id: positions.id });
        await db.insert(positionVersions).values({
          orgId: t.orgId,
          positionId: position!.id,
          effectiveFrom: seat!.effectiveFrom,
          status: 'active',
          title: seat!.title,
          departmentId: seat!.departmentId,
          gradeId: seat!.gradeId,
          legalEntityId: seat!.legalEntityId,
          locationId: seat!.locationId,
          reportsToPositionId: null,
        });
        const [person] = await db
          .insert(people)
          .values({ orgId: t.orgId, fullName: `Extra ${i} Demo-Close` })
          .returning({ id: people.id });
        const [employment] = await db
          .insert(employments)
          .values({
            orgId: t.orgId,
            personId: person!.id,
            positionId: position!.id,
            startDate: '2025-01-01',
          })
          .returning({ id: employments.id });
        await db.insert(employmentDetails).values({
          orgId: t.orgId,
          employmentId: employment!.id,
          employeeCode: `RPTX${i}`,
          dateOfJoining: '2025-01-01',
          employmentType: 'permanent',
        });
      }
    }
  });
});
