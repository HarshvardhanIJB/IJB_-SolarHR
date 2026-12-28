import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  documents,
  documentTypes,
  documentVersions,
  employmentDetails,
  employments,
  leaveRequests,
  leaveTypeVersions,
  legalEntities,
  legalEntityRegistrations,
  orgs,
  people,
  personIdentifiers,
  reportExports,
  positions,
  positionVersions,
  roleAssignments,
  rolePermissions,
  roles,
  statutoryObligations,
  users,
} from '@solarhr/db';
import {
  approveRequest,
  createDelegation,
  getFieldCipher,
  loadActor,
  revokeDelegation,
  sealSensitive,
  withdrawRequest,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { requestDownload } from '@solarhr/core/documents';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import {
  createSeededTestDatabase,
  databaseTestGate,
  nextTestPhone,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createClaimsTable, createClaimWorkflow, runner } from '@solarhr/core/testing/approvals';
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
import { EXIT_END_REASON } from '@solarhr/module-offboarding';
import { recordNoEarlierPay } from '@solarhr/module-opening-pay';
import { seedOpeningPay } from '@solarhr/module-opening-pay/seed';
import { runOutputsSweep } from '@solarhr/module-payroll-outputs';
import { addDebitAccount, lockAugust, startStory } from '@solarhr/module-payroll-outputs/testing';
import { runSummary, setPayrollRunClockOverride } from '@solarhr/module-payroll-run';
import { PERSON_OWNER } from '@solarhr/module-people';
import { EXIT_END_MARKER } from '@solarhr/module-people/reports';
import {
  downloadExport,
  listMyExports,
  loadDashboard,
  PDF_MAX_ROWS,
  registerReport,
  requestExport,
  runExportSweep,
  runReport,
  unregisterReport,
  type ReportResult,
} from '@solarhr/module-reports';
import { seedReports } from '@solarhr/module-reports/seed';
import '../report-catalogue';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
const DAY = '2026-12-15';
const NOW = ist(DAY, '10:00');
const ID = '00000000-0000-4000-8000-000000000001';
/** Full numbers the seeds invent; none may appear in anything a report returns or writes. */
const FULL_NUMBERS = /ZZZP[A-Z]\d{4}[A-Z]|9999 ?0000 ?\d{4}|1000000000\d\d|000555\d{6}/;

describe.skipIf(!gate.available)('reports and dashboards (database)', () => {
  let t: SeededTestDatabase;
  /** Company A (RPT) and company B (OTH): a team of seven each, by the period-close fixture. */
  let fx: TeamFixture;
  let other: TeamFixture;
  /** Worked in company B until the end of 2025 and in company A since. */
  let movedId: string;
  let lead: Actor;
  let hr: Actor;
  let hrexec: Actor;
  let director: Actor;
  let payroll: Actor;
  let admin: Actor;
  /** An HR administrator of company A only, one of company B only, and a director of company A. */
  let hrA: Actor;
  let hrB: Actor;
  let directorA: Actor;
  let objects: TestObjectStore;

  /** A new login holding one role in one legal entity. */
  async function inEntity(name: string, roleKey: string, entityId: string): Promise<Actor> {
    const db = t.client.db;
    const id = randomUUID();
    await db.insert(users).values({
      id,
      orgId: t.orgId,
      name,
      email: `${id}@demo.solarhr.test`,
      emailVerified: true,
      phoneNumber: await nextTestPhone(t.client.pool),
      phoneNumberVerified: true,
      userType: 'staff',
    });
    await db.insert(roleAssignments).values({
      orgId: t.orgId,
      userId: id,
      roleId: t.id(`role:${roleKey}`),
      scopeType: 'entity',
      scopeRef: entityId,
      effectiveFrom: '2024-04-01',
    });
    return loadActor(db, { orgId: t.orgId, userId: id });
  }

  const employ = async (
    personId: string,
    positionId: string,
    start: string,
    end: string | null,
    code: string,
    joined = start,
  ) => {
    const db = t.client.db;
    const [employment] = await db
      .insert(employments)
      .values({ orgId: t.orgId, personId, positionId, startDate: start, endDate: end })
      .returning({ id: employments.id });
    await db.insert(employmentDetails).values({
      orgId: t.orgId,
      employmentId: employment!.id,
      employeeCode: code,
      dateOfJoining: joined,
      employmentType: 'permanent',
    });
  };

  const setSeat = (personId: string, values: { startDate?: string; endDate?: string }) =>
    t.client.db
      .update(employments)
      .set(values)
      .where(and(eq(employments.orgId, t.orgId), eq(employments.personId, personId)));

  /** The facts every figure below is stated from. */
  async function seedFigures() {
    const db = t.client.db;
    // In A: Chetan joined this month, Bala is on notice, Dev left this month.
    await setSeat(fx.persons.chetan, { startDate: '2026-12-02' });
    await db.execute(
      sql`update employment_details set date_of_joining = '2026-12-02' where employment_id in
            (select id from employments where person_id = ${fx.persons.chetan}::uuid)`,
    );
    // A last day far ahead: the reporting line is read on the real date, whatever DAY is.
    await setSeat(fx.persons.bala, { endDate: '2099-12-31' });
    await setSeat(fx.persons.dev, { endDate: '2026-12-05' });
    // In B: Bala is on notice as well, and Chetan has left.
    await setSeat(other.persons.bala, { endDate: '2099-12-31' });
    await setSeat(other.persons.chetan, { endDate: '2026-11-30' });
    // Tara sat in B's empty seat, then moved to A's.
    const [tara] = await db
      .insert(people)
      .values({ orgId: t.orgId, fullName: 'Tara Moved Demo-Close' })
      .returning({ id: people.id });
    movedId = tara!.id;
    await employ(movedId, other.seats.vacant, '2024-01-01', '2025-12-31', 'MOV001');
    await employ(movedId, fx.seats.vacant, '2026-01-01', null, 'MOV002', '2024-01-01');

    // The seeds give nobody an ESIC number: Asha of A has an invented one.
    const sealed = await sealSensitive(getFieldCipher(), {
      orgId: t.orgId,
      kind: 'esic',
      purpose: 'person_identifiers.value',
      value: '3100004217',
    });
    await db.insert(personIdentifiers).values({
      orgId: t.orgId,
      personId: fx.persons.asha,
      kind: 'esic',
      valueEnc: sealed.enc,
      valueBidx: sealed.bidx,
      valueLast4: sealed.last4,
      status: 'active',
      effectiveFrom: '2020-01-01',
    });

    // One licence running out in each company.
    const [licence] = await db
      .select({ id: documentTypes.id })
      .from(documentTypes)
      .where(and(eq(documentTypes.orgId, t.orgId), eq(documentTypes.key, 'professional_licence')));
    for (const team of [fx, other]) {
      await db.insert(documents).values({
        orgId: t.orgId,
        documentTypeId: licence!.id,
        ownerEntityType: PERSON_OWNER,
        ownerEntityId: team.persons.asha,
        subjectUserId: team.persons.asha,
        legalEntityId: team.entityId,
        departmentId: team.departmentId,
        title: `${team.prefix} wireman permit`,
        status: 'active',
        expiresOn: '2027-01-10',
      });
    }

    // Leave: Asha is away today in both companies; Bala of A has asked for a later day.
    const [version] = await db
      .select({ id: leaveTypeVersions.id, typeId: leaveTypeVersions.leaveTypeId })
      .from(leaveTypeVersions)
      .where(eq(leaveTypeVersions.orgId, t.orgId))
      .limit(1);
    const leave = (team: TeamFixture, key: 'asha' | 'bala', date: string, status: string) =>
      db.insert(leaveRequests).values({
        orgId: t.orgId,
        personId: team.persons[key],
        leaveTypeId: version!.typeId,
        leaveTypeVersionId: version!.id,
        fromDate: date,
        toDate: date,
        milliDays: 1000,
        reason: 'Invented for the report tests.',
        status,
        legalEntityId: team.entityId,
        departmentId: team.departmentId,
      });
    await leave(fx, 'asha', DAY, 'approved');
    await leave(fx, 'bala', '2026-12-21', 'pending');
    await leave(other, 'asha', DAY, 'approved');

    // A provident fund registration each, and in A one filing record from early 2025.
    for (const team of [fx, other]) {
      await db.insert(legalEntityRegistrations).values({
        orgId: t.orgId,
        legalEntityId: team.entityId,
        kind: 'pf',
        registrationNumber: `DEMO${team.prefix}PF0001`,
        effectiveFrom: '2024-01-01',
      });
    }
    await db.insert(statutoryObligations).values({
      orgId: t.orgId,
      legalEntityId: fx.entityId,
      kind: 'pf',
      periodFrom: '2025-01-01',
    });
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedHomeForTest(t);
    await seedReports(t.client.db, t.orgId);
    await createClaimsTable(t.client.db);
    await createClaimWorkflow(t);
    pinClocks(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'RPT' });
    other = await createTeamFixture(t.client.db, t.orgId, { prefix: 'OTH' });
    await seedFigures();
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
    hrA = await inEntity('Hema Company-A', 'hr_admin', fx.entityId);
    hrB = await inEntity('Bina Company-B', 'hr_admin', other.entityId);
    directorA = await inEntity('Dilip Company-A', 'director', fx.entityId);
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

  const column = (r: ReportResult, key: string) => r.rows.map((row) => row[key]);
  const options = (r: ReportResult, key: string) =>
    r.filterViews.find((f) => f.key === key)?.options?.map((o) => o.value) ?? [];
  const total = (r: ReportResult) => r.rows.find((row) => row.group === 'All')!;
  const moved = 'Tara Moved Demo-Close';

  describe('scope', () => {
    it('gives two viewers different rows and totals', async () => {
      const all = await run(hr, 'people.headcount');
      const mine = await run(lead, 'people.headcount');
      expect(names(mine)).toEqual(teamNamesOf('lead', 'asha', 'bala', 'chetan'));
      expect(all.rows.length).toBeGreaterThan(mine.rows.length);
      expect(names(all)).toEqual(expect.arrayContaining(teamNamesOf('director', 'head', 'dev')));
      expect(total(await run(hr, 'attrition.rates')).closing).toBe(all.rows.length);
      expect(total(await run(lead, 'attrition.rates')).closing).toBe(4);

      const hrDays = await run(hr, 'attendance.summary');
      const leadDays = await run(lead, 'attendance.summary');
      // The attendance read lists people in service with no last day passed.
      expect(names(leadDays)).toEqual(teamNamesOf('asha', 'bala', 'chetan'));
      expect(hrDays.rows.length).toBeGreaterThan(leadDays.rows.length);
    });

    it('cannot be widened by a filter or an id', async () => {
      const [base] = await t.client.db
        .select({ id: legalEntities.id })
        .from(legalEntities)
        .where(eq(legalEntities.code, 'DHE'));
      await expect(run(hrA, 'people.headcount', { entity: base!.id })).rejects.toMatchObject({
        code: 'errors.reports.filter',
      });
      // The same filter narrows the list for someone who has that company.
      expect((await run(hr, 'people.headcount', { entity: base!.id })).rows.length).toBeGreaterThan(
        0,
      );
      await expect(
        run(lead, 'people.headcount', { personId: fx.persons.dev }),
      ).rejects.toMatchObject({ code: 'errors.reports.filter' });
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

    it('limits leave, vacancies, dues and expiring documents to the viewer’s company', async () => {
      expect(column(await run(hrA, 'leave.requests'), 'name').sort()).toEqual(
        teamNamesOf('asha', 'bala'),
      );
      expect(column(await run(hrB, 'leave.requests'), 'name')).toEqual([other.names.asha]);

      expect(column(await run(hrA, 'org.vacancies'), 'seat')).toEqual(['RPT-0008']);
      // B’s seat that Tara left is the one nobody holds.
      expect(column(await run(hrB, 'org.vacancies'), 'seat')).toEqual(['OTH-0004', 'OTH-0007']);

      expect(column(await run(hrA, 'people.documents_expiring'), 'document')).toEqual([
        'RPT wireman permit',
      ]);
      expect(column(await run(hrB, 'people.documents_expiring'), 'document')).toEqual([
        'OTH wireman permit',
      ]);

      const dues = await run(hrA, 'statutory.dues');
      expect([...new Set(column(dues, 'entity'))]).toEqual(['RPT Demo Close Private Limited']);
      expect([...new Set(column(await run(hrB, 'statutory.dues'), 'entity'))]).toEqual([
        'OTH Demo Close Private Limited',
      ]);
      // Overdue however old: the list starts at A’s first filing record, not six months back.
      const overdue = await run(hrA, 'statutory.dues', { window: 'overdue' });
      expect(column(overdue, 'periodFrom')).toContain('2025-04-01');
      // The months the rule packs cannot date are named, within what is shown.
      expect(overdue.notice).toContain('Provident fund Jan 2025 to Mar 2025 (3)');
      expect((await run(hrA, 'statutory.dues', { window: '30' })).notice).toBeNull();
      // B has neither a locked run nor a filing record: nothing of it is overdue from before.
      const theirs = await run(hrB, 'statutory.dues');
      expect(theirs.notice).toBeNull();
      for (const from of column(theirs, 'periodFrom'))
        expect(String(from) >= '2026-11-01').toBe(true);
    });

    /** Gives company B registrations for one test and takes them away again. */
    async function withRegistrations(
      rows: { kind: 'tan' | 'lwf' | 'pt'; stateCode: string | null }[],
      work: () => Promise<void>,
    ) {
      const made = await t.client.db
        .insert(legalEntityRegistrations)
        .values(
          rows.map((row, i) => ({
            ...row,
            orgId: t.orgId,
            legalEntityId: other.entityId,
            registrationNumber: `DEMOOTHX${i}`,
            effectiveFrom: '2024-01-01',
          })),
        )
        .returning({ id: legalEntityRegistrations.id });
      try {
        await work();
      } finally {
        for (const { id } of made)
          await t.client.db
            .delete(legalEntityRegistrations)
            .where(eq(legalEntityRegistrations.id, id));
      }
    }

    it('names as undated only the months the calendar has no rule for', async () => {
      // A quarterly return (TAN), a once-a-year fund (Karnataka), and a state with no rules at all.
      await withRegistrations(
        [
          { kind: 'tan', stateCode: null },
          { kind: 'lwf', stateCode: 'KA' },
          { kind: 'pt', stateCode: 'WB' },
        ],
        async () => {
          const dues = await run(hrB, 'statutory.dues');
          expect(dues.notice).toContain('Professional tax (WB) Nov 2026 to Feb 2027 (4)');
          // Months an entry does not apply to are not filings, dated or not.
          expect(dues.notice).not.toContain('TDS');
          expect(dues.notice).not.toContain('welfare');
        },
      );
    });

    it('keeps last month once this month is recorded, and whatever has still to fall due', async () => {
      // In May the March quarter's TDS statement (due 31 May) is keyed two months back.
      const may = ist('2027-05-10', '10:00');
      setPayrollRunClockOverride(() => may);
      try {
        await withRegistrations([{ kind: 'tan', stateCode: null }], async () => {
          const dues = await as(hrB, (s) => runReport(s, { id: 'statutory.dues' }, { now: may }));
          expect(
            dues.rows
              .filter((r) => String(r.periodFrom) < '2027-04-01')
              .map((r) => [r.kind, r.periodFrom, r.dueDate]),
          ).toEqual([['Quarterly TDS return', '2027-03-01', '2027-05-31']]);
        });
      } finally {
        setPayrollRunClockOverride(null);
      }

      const months = async () => column(await run(hrB, 'statutory.dues'), 'periodFrom') as string[];
      expect(await months()).toContain('2026-11-01');
      // Last: an obligation once recorded is never deleted.
      await t.client.db.insert(statutoryObligations).values({
        orgId: t.orgId,
        legalEntityId: other.entityId,
        kind: 'pf',
        periodFrom: '2026-12-01',
      });
      expect(await months()).toContain('2026-11-01');
    });

    it('shows each company its own history of someone who moved between them', async () => {
      const joiners = (actor: Actor) =>
        run(actor, 'attrition.movement', { from: '2024-01-01', to: DAY, event: 'joined' });
      expect(column(await joiners(hrB), 'name')).toContain(moved);
      expect(column(await joiners(hrA), 'name')).not.toContain(moved);
      expect(JSON.stringify((await joiners(hrA)).rows)).not.toContain('OTH');

      const then = (actor: Actor) => run(actor, 'people.headcount', { asOf: '2025-06-01' });
      expect(column(await then(hrB), 'name')).toContain(moved);
      expect(column(await then(hrA), 'name')).not.toContain(moved);
      // Each company is shown the code of its own employment of them.
      const code = (r: ReportResult) => r.rows.find((x) => x.name === moved)?.code;
      expect(code(await then(hrB))).toBe('MOV001');
      expect(code(await joiners(hrB))).toBe('MOV001');
      expect(code(await run(hrA, 'people.headcount'))).toBe('MOV002');
      // And today only A has them.
      expect(column(await run(hrA, 'people.headcount'), 'name')).toContain(moved);
      expect(column(await run(hrB, 'people.headcount'), 'name')).not.toContain(moved);

      expect(options(await run(hrA, 'people.headcount'), 'entity')).toEqual([fx.entityId]);
      expect(options(await run(hrB, 'people.headcount'), 'entity')).toEqual([other.entityId]);

      const year = (actor: Actor) =>
        run(actor, 'attrition.rates', { from: '2025-01-01', to: '2025-12-31', by: 'entity' });
      // Director, head, lead, Asha, Bala and Dev each; B had Tara as well.
      expect(total(await year(hrA))).toMatchObject({ closing: 6, leavers: 0 });
      expect(total(await year(hrB))).toMatchObject({ closing: 7, leavers: 0 });
    });
  });

  describe('what a basic reader is told', () => {
    const row = (r: ReportResult, name: string) => r.rows.find((x) => x.name === name);

    it('judges the right to read exits company by company', async () => {
      // A director of company A (exit access there) who may also see everyone's basic record.
      const db = t.client.db;
      const [role] = await db
        .insert(roles)
        .values({ orgId: t.orgId, key: 'plain_reader_rpt', name: 'Plain reader (test)' })
        .returning({ id: roles.id });
      await db.insert(rolePermissions).values(
        ['people.profile.basic.read', 'reports.report.read'].map((permission) => ({
          orgId: t.orgId,
          roleId: role!.id,
          permission,
        })),
      );
      const login = await inEntity('Mira Mixed-Reader', 'director', fx.entityId);
      await db.insert(roleAssignments).values({
        orgId: t.orgId,
        userId: login.userId!,
        roleId: role!.id,
        scopeType: 'all',
        effectiveFrom: '2024-04-01',
      });
      const mixed = await loadActor(db, { orgId: t.orgId, userId: login.userId! });
      // Both teams have the same names: the codes tell the companies apart.
      const list = await run(mixed, 'people.headcount');
      const status = (code: string) => list.rows.find((x) => x.code === code)?.status;
      expect([status('RPT005'), status('OTH005')]).toEqual(['On notice', 'In service']);
      expect(column(await run(mixed, 'people.headcount', { status: 'on_notice' }), 'code')).toEqual(
        ['RPT005'],
      );
      const left = await run(mixed, 'attrition.movement', { from: '2026-01-01', event: 'left' });
      const how = (code: string) => left.rows.find((x) => x.code === code)?.how;
      expect([how('RPT007'), how('OTH006')]).toEqual(['Dismissed or ended', null]);
      const rates = await run(mixed, 'attrition.rates', { from: '2026-01-01', by: 'entity' });
      expect(rates.rows.find((x) => x.group === 'OTH')).toMatchObject({
        leavers: 1,
        resigned: 0,
        ended: 0,
      });
    });

    it('shows the dates their screens show, and nobody as on notice', async () => {
      const list = await run(lead, 'people.headcount');
      expect(list.columns.map((c) => c.key)).toEqual([
        'code',
        'name',
        'title',
        'department',
        'grade',
        'entity',
        'location',
        'joined',
        'status',
        'lastDay',
      ]);
      // The joining date and the last day are on the job tab at basic; "on notice" is on no screen.
      expect(row(list, fx.names.chetan)).toMatchObject({ joined: '2026-12-02' });
      expect(row(list, fx.names.bala)).toMatchObject({
        status: 'In service',
        lastDay: '2099-12-31',
      });
      expect(row(await run(hrA, 'people.headcount'), fx.names.bala)?.status).toBe('On notice');
      // Payroll reads the full record but not exits, so it is told no more than the screens say.
      expect(row(await run(payroll, 'people.headcount'), fx.names.bala)?.status).toBe('In service');
      expect(list.filterViews.map((f) => f.key)).not.toContain('asOf');
      expect(list.filterViews.map((f) => f.key)).not.toContain('status');
      for (const filters of [{ status: 'on_notice' }, { asOf: '2025-06-01' }])
        await expect(run(lead, 'people.headcount', filters)).rejects.toMatchObject({
          code: 'errors.reports.filter',
        });
    });

    it('names leavers as the directory does, and says how they left only to a reader of exits', async () => {
      const mine = await run(lead, 'attrition.movement');
      expect(mine.columns.map((c) => c.key)).not.toContain('how');
      expect(mine.rows).toEqual([
        expect.objectContaining({ event: 'Joined', name: fx.names.chetan, date: '2026-12-02' }),
      ]);
      const left = await run(directorA, 'attrition.movement', { event: 'left' });
      expect(left.rows).toEqual([
        expect.objectContaining({
          name: fx.names.dev,
          date: '2026-12-05',
          how: 'Dismissed or ended',
        }),
      ]);
      // Gone from today's list, and the only one gone from it.
      expect(column(await run(directorA, 'people.headcount'), 'name')).not.toContain(fx.names.dev);
      expect((await run(directorA, 'people.headcount')).rows).toHaveLength(7);
    });
  });

  it('reads the same end reason offboarding writes, so a rehire is not taken for a transfer', () => {
    expect(EXIT_END_MARKER).toBe(EXIT_END_REASON);
  });

  describe('masking and columns', () => {
    const masks = {
      pan: /^X{6}\w{4}$/,
      aadhaar: /^XXXX XXXX \d{4}$/,
      uan: /^X{8}\d{4}$/,
      esic: /^X{8}\d{4}$/,
      bank: /^X{6}\d{4}$/,
    };

    it('keeps every identifier masked on screen and in Excel', async () => {
      const report = await run(hr, 'people.records');
      const shown: string[] = [];
      for (const [key, form] of Object.entries(masks)) {
        const values = report.rows.flatMap((r) => (r[key] ? [String(r[key])] : []));
        expect([key, values.length > 0]).toEqual([key, true]);
        for (const value of values) expect(value).toMatch(form);
        shown.push(values[0]!);
      }
      expect(JSON.stringify(report.rows)).not.toMatch(FULL_NUMBERS);
      expect(JSON.stringify(report.rows)).not.toContain('3100004217');

      const out = await as(hr, (s) =>
        requestExport(s, { id: 'people.records', format: 'xlsx' }, { now: NOW }),
      );
      if (out.kind !== 'file') throw new Error('expected a direct file');
      const cells = (await sheetRows(out.base64)).flat().join('\n');
      for (const value of shown) expect(cells).toContain(value);
      expect(cells).not.toMatch(FULL_NUMBERS);
    });

    it('leaves the identifier columns out for a viewer without the right to them', async () => {
      const db = t.client.db;
      const [role] = await db
        .insert(roles)
        .values({ orgId: t.orgId, key: 'records_reader_rpt', name: 'Records reader (test)' })
        .returning({ id: roles.id });
      await db.insert(rolePermissions).values(
        ['people.profile.read', 'reports.report.read', 'reports.report.export'].map(
          (permission) => ({
            orgId: t.orgId,
            roleId: role!.id,
            permission,
          }),
        ),
      );
      const reader = await inEntity('Rani Records-Only', 'employee', fx.entityId);
      await db.insert(roleAssignments).values({
        orgId: t.orgId,
        userId: reader.userId!,
        roleId: role!.id,
        scopeType: 'all',
        effectiveFrom: '2024-04-01',
      });
      const actor = await loadActor(db, { orgId: t.orgId, userId: reader.userId! });
      const report = await run(actor, 'people.records');
      expect(report.columns.map((c) => c.key)).toEqual([
        'code',
        'name',
        'department',
        'missing',
        'blocks',
      ]);
      expect(report.rows.length).toBeGreaterThan(0);
      expect(Object.keys(report.rows[0]!)).not.toContain('pan');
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
      const key = async () =>
        (
          await t.client.db
            .select({ key: documentVersions.storageKey, purged: documentVersions.purgedAt })
            .from(documentVersions)
            .where(eq(documentVersions.documentId, stored[0]!.document_id))
        )[0]!;
      expect(await objects.store.head((await key()).key)).not.toBeNull();
      expect(
        await runExportSweep(t.client.db, { deps: { store: objects.store }, now: later }),
      ).toMatchObject({ expired: 1, failed: 0 });
      // The file itself is gone, not only the link to it.
      expect(await objects.store.head((await key()).key)).toBeNull();
      expect((await key()).purged).not.toBeNull();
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

    it('does not hand out an inbox file once the delegation behind it has ended', async () => {
      const manager = await t.actor('manager');
      const { request } = await runner(t).submitClaim(
        'employee',
        {},
        { title: 'Delegated travel claim' },
      );
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
        new Date(),
      );
      const delegation = await as(manager, (s) =>
        createDelegation(s, { delegateId: director.userId!, startsOn: today, endsOn: today }),
      );
      const waiting = await run(director, 'approvals.waiting');
      expect(column(waiting, 'request')).toContain('Delegated travel claim');
      // Every pending request is listed to a reader of all of them, but not what it says.
      const all = await run(director, 'approvals.pending');
      expect(all.columns.map((c) => c.key)).toEqual(['kind', 'sent', 'days']);
      expect(JSON.stringify(all.rows)).not.toContain('Delegated travel claim');

      const asked = await as(director, (s) =>
        requestExport(s, { id: 'approvals.waiting', format: 'xlsx' }, { now: NOW, directLimit: 0 }),
      );
      if (asked.kind !== 'queued') throw new Error('expected a queued file');
      await runExportSweep(t.client.db, { deps: { store: objects.store }, now: NOW });
      const take = () =>
        as(director, (s) =>
          downloadExport(s, { id: asked.exportId }, { now: NOW, deps: { store: objects.store } }),
        );
      await expect(take()).resolves.toBeDefined();
      await as(manager, (s) => revokeDelegation(s, delegation.id));
      await expect(take()).rejects.toMatchObject({ code: 'errors.reports.rightsChanged' });
      // Taken back, so it waits in nobody's inbox for the figures below.
      await as(await t.actor('employee'), (s) => withdrawRequest(s, request.id));
    });

    it('empties a request that failed after its file was stored', async () => {
      const asked = await as(hr, (s) =>
        requestExport(s, { id: 'people.headcount', format: 'xlsx' }, { now: NOW, directLimit: 0 }),
      );
      if (asked.kind !== 'queued') throw new Error('expected a queued file');
      await runExportSweep(t.client.db, { deps: { store: objects.store }, now: NOW });
      const [stored] = await t.client.db
        .select({ key: documentVersions.storageKey, id: documentVersions.documentId })
        .from(reportExports)
        .innerJoin(documentVersions, eq(documentVersions.documentId, reportExports.documentId))
        .where(eq(reportExports.id, asked.exportId));
      expect(await objects.store.head(stored!.key)).not.toBeNull();
      // As if the worker had stopped after storing, and the next pass could not make it again.
      await t.client.db
        .update(reportExports)
        .set({ status: 'failed', documentId: null })
        .where(eq(reportExports.id, asked.exportId));
      await runExportSweep(t.client.db, { deps: { store: objects.store }, now: NOW });
      expect(await objects.store.head(stored!.key)).toBeNull();
      const [document] = await t.client.db
        .select({ status: documents.status })
        .from(documents)
        .where(eq(documents.id, stored!.id));
      expect(document!.status).toBe('purged');
    });

    it('records nothing for a pass that lost its claim while drawing, and keeps no file', async () => {
      const asked = await as(hr, (s) =>
        requestExport(s, { id: 'people.headcount', format: 'pdf' }, { now: NOW }),
      );
      if (asked.kind !== 'queued') throw new Error('expected a queued file');
      const renderer = {
        fontCss: '',
        render: async () => {
          // Another pass takes the request over while this one is still at work.
          await t.client.db
            .update(reportExports)
            .set({ claimedAt: new Date(NOW.getTime() + 1000) })
            .where(eq(reportExports.id, asked.exportId));
          return Buffer.from('%PDF-1.7\n');
        },
      };
      expect(
        await runExportSweep(t.client.db, { deps: { store: objects.store, renderer }, now: NOW }),
      ).toMatchObject({ made: 0, failed: 0 });
      const [row] = await t.client.db
        .select()
        .from(reportExports)
        .where(eq(reportExports.id, asked.exportId));
      expect([row!.status, row!.documentId]).toEqual(['running', null]);
      const stored = await t.client.db
        .select({ status: documents.status, key: documentVersions.storageKey })
        .from(documents)
        .innerJoin(documentVersions, eq(documentVersions.documentId, documents.id))
        .where(eq(documents.ownerEntityId, asked.exportId));
      expect(stored.map((d) => d.status)).toEqual(['purged']);
      expect(await objects.store.head(stored[0]!.key)).toBeNull();
      await t.client.db
        .update(reportExports)
        .set({ status: 'failed' })
        .where(eq(reportExports.id, asked.exportId));
    });

    it('keeps one person’s requests from another in the database itself', async () => {
      const seen = async (actor: Actor) =>
        (
          await as(actor, (s) =>
            s.tx.execute<{ requested_by: string }>(sql`select requested_by from report_exports`),
          )
        ).rows.map((r) => r.requested_by);
      expect((await seen(hr)).length).toBeGreaterThan(0);
      expect(new Set(await seen(hr))).toEqual(new Set([hr.userId]));
      expect(await seen(admin)).toEqual([]);
    });

    it('checks the row limit again when the worker makes the file', async () => {
      let size = 3;
      registerReport({
        id: 'test.growing',
        title: 'Growing list',
        note: 'Invented rows.',
        group: 'people',
        anyOf: ['reports.report.read'],
        filters: [],
        columns: [{ key: 'c', header: 'Column', type: 'text' }],
        rows: async () => Array.from({ length: size }, () => ({ c: 'x' })),
      });
      try {
        const asked = await as(hr, (s) =>
          requestExport(s, { id: 'test.growing', format: 'pdf' }, { now: NOW }),
        );
        if (asked.kind !== 'queued') throw new Error('expected a queued file');
        size = PDF_MAX_ROWS + 1;
        const renderer = { fontCss: '', render: async () => Buffer.from('%PDF-1.7\n') };
        expect(
          await runExportSweep(t.client.db, { deps: { store: objects.store, renderer }, now: NOW }),
        ).toMatchObject({ made: 0, failed: 1 });
        const [mine] = await as(hr, (s) => listMyExports(s, { now: NOW }));
        expect(mine).toMatchObject({ status: 'failed', errorCode: 'errors.reports.tooLarge' });
      } finally {
        unregisterReport('test.growing');
      }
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
    const figures = async (actor: Actor, key: 'hr' | 'director' | 'manager' | 'payroll') => {
      const view = await as(actor, (s) => loadDashboard(s, { key }, { now: NOW }));
      return Object.fromEntries(view.tiles.map((tile) => [tile.id, tile.value]));
    };

    it('shows numbers that are each the size or sum of the list they open', async () => {
      for (const [actor, key] of [
        [hr, 'hr'],
        [director, 'director'],
        [lead, 'manager'],
        [payroll, 'payroll'],
        [hrA, 'hr'],
        [directorA, 'director'],
      ] as const) {
        const view = await as(actor, (s) => loadDashboard(s, { key }, { now: NOW }));
        expect(view.tiles.length).toBeGreaterThan(2);
        for (const tile of view.tiles) {
          const report = await run(actor, tile.report, tile.filters);
          if (tile.id === 'leaversYear') expect(tile.value).toBe(total(report).leavers);
          else if (tile.id === 'peoplePaid')
            expect(tile.value).toBe(report.rows.reduce((sum, r) => sum + Number(r.people), 0));
          else if (tile.type === 'integer')
            expect([tile.id, tile.value]).toEqual([tile.id, report.rows.length]);
        }
      }
    });

    it('shows company A’s HR the figures of company A', async () => {
      expect(await figures(hrA, 'hr')).toEqual({
        headcount: 7,
        joiners: 1,
        leavers: 1,
        onNotice: 1,
        vacancies: 1,
        exceptions: expect.any(Number),
        onLeave: 1,
        pending: expect.any(Number),
        waiting: 0,
        expiring: 1,
        blocking: 7,
      });
    });

    it('shows company A’s director headcount, attrition and leavers, and no names behind them', async () => {
      // 90 seats counted over 13 days: director, head, lead, Asha and Bala all 13; Tara and Dev 12;
      // Chetan 1. One leaver over an average of 6.9 is 14.4 %.
      expect(await figures(directorA, 'director')).toEqual({
        headcount: 7,
        payrollCost: null,
        attritionRate: 14.4,
        leaversYear: 1,
        vacancies: 1,
        dueSoon: expect.any(Number),
        overdue: expect.any(Number),
        waiting: 0,
      });
    });

    it('counts a manager’s own team only, and refuses another role’s dashboard', async () => {
      expect(await figures(lead, 'manager')).toEqual({
        teamSize: 4,
        onLeave: 1,
        leaveAsked: 1,
        exceptions: expect.any(Number),
        waiting: 0,
        teamJoiners: 1,
        teamLeavers: 0,
      });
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
      // The report builder (WP-61a).
      'builder.datasets': (c) => c.reports.builder.datasets(),
      'builder.preview': (c) => c.reports.builder.preview({ datasetId: 'people', query: {} }),
      'builder.export': (c) =>
        c.reports.builder.export({ source: { reportId: ID }, format: 'csv' }),
      'saved.list': (c) => c.reports.saved.list(),
      'saved.get': (c) => c.reports.saved.get({ id: ID }),
      'saved.run': (c) => c.reports.saved.run({ id: ID }),
      'saved.create': (c) => c.reports.saved.create({ name: 'A', datasetId: 'people', query: {} }),
      'saved.update': (c) => c.reports.saved.update({ id: ID, name: 'A', query: {} }),
      'saved.remove': (c) => c.reports.saved.remove({ id: ID }),
      'saved.duplicate': (c) => c.reports.saved.duplicate({ id: ID, name: 'B' }),
      'saved.choices': (c) => c.reports.saved.choices(),
      'saved.share': (c) => c.reports.saved.share({ id: ID, roleIds: [], userIds: [] }),
      'schedules.list': (c) => c.reports.schedules.list({}),
      'schedules.create': (c) =>
        c.reports.schedules.create({
          reportId: ID,
          rule: { frequency: 'daily', at: '09:00', format: 'csv' },
        }),
      'schedules.update': (c) =>
        c.reports.schedules.update({
          id: ID,
          rule: { frequency: 'daily', at: '09:00', format: 'csv' },
        }),
      'schedules.setStatus': (c) => c.reports.schedules.setStatus({ id: ID, status: 'paused' }),
      'schedules.remove': (c) => c.reports.schedules.remove({ id: ID }),
      'schedules.deliveries': (c) => c.reports.schedules.deliveries({}),
      'schedules.download': (c) => c.reports.schedules.download({ id: ID }),
      'boards.list': (c) => c.reports.boards.list(),
      'boards.get': (c) => c.reports.boards.get({ id: ID }),
      'boards.tile': (c) => c.reports.boards.tile({ boardId: ID, key: 'a' }),
      'boards.create': (c) => c.reports.boards.create({ name: 'A', tiles: [] }),
      'boards.update': (c) => c.reports.boards.update({ id: ID, name: 'A', tiles: [] }),
      'boards.remove': (c) => c.reports.boards.remove({ id: ID }),
      'boards.share': (c) => c.reports.boards.share({ id: ID, roleIds: [], userIds: [] }),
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

  describe('pay figures', () => {
    let net: bigint;
    let cost: bigint;
    let paid: number;
    let runEntity: string;

    beforeAll(async () => {
      // Before the logins are made, so that payroll's hold the opening-pay rights.
      await seedOpeningPay(t.client.db, t.orgId);
      const story = await startStory(t, { prefix: 'RPA' });
      // August is the first run here: payroll states that nobody was paid earlier in the tax year,
      // and a second person approves, or the run would not work their tax out.
      const stated = await as(story.preparer, (s) =>
        recordNoEarlierPay(s, {
          personIds: (['director', 'head', 'lead', 'asha', 'bala', 'dev'] as const).map(
            (key) => story.team.fx.persons[key],
          ),
          reason: 'The company began paying here in August.',
          before: '2026-08',
        }),
      );
      await as(story.verifier, (s) =>
        approveRequest(s, stated.approvalRequestId, { comment: null }),
      );
      await addDebitAccount(story);
      const runId = await lockAugust(story);
      await runOutputsSweep(t.client.db, { deps: { store: objects.store } });
      pinClocks(() => NOW);
      const summary = await as(story.preparer, (s) => runSummary(s, { runId }));
      net = BigInt(summary.totals.net);
      cost = BigInt(summary.totals.employerCost);
      paid = Number(summary.totals.people);
      runEntity = story.team.fx.entityId;
    }, 300_000);

    it('are the locked run’s own figures on the payroll and director dashboards', async () => {
      const tile = async (actor: Actor, key: 'payroll' | 'director', id: string) =>
        (await as(actor, (s) => loadDashboard(s, { key }, { now: NOW }))).tiles.find(
          (x) => x.id === id,
        )?.value;
      expect(await tile(payroll, 'payroll', 'netPay')).toBe(net.toString());
      expect(await tile(director, 'director', 'payrollCost')).toBe(cost.toString());
      // One run, locked: nothing is open, and there is no earlier month to compare with.
      expect(await tile(payroll, 'payroll', 'runsOpen')).toBe(0);
      expect(await tile(payroll, 'payroll', 'peoplePaid')).toBe(paid);
      expect(await tile(payroll, 'payroll', 'netChange')).toBeNull();
      const view = await as(payroll, (s) => loadDashboard(s, { key: 'payroll' }, { now: NOW }));
      for (const x of view.tiles.filter((y) => y.type === 'integer' && y.id !== 'peoplePaid'))
        expect([x.id, x.value]).toEqual([
          x.id,
          (await run(payroll, x.report, x.filters)).rows.length,
        ]);
    });

    it('are limited to the companies a cost grant names, on the default view too', async () => {
      const theirs = await inEntity('Kiran Cost-Run', 'director', runEntity);
      const report = await run(theirs, 'payroll.cost');
      expect(report.rows.find((r) => r.group === 'Total')?.cost).toBe(cost.toString());
      expect((await run(directorA, 'payroll.cost')).rows).toEqual([]);
      // Nor by asking for the month outright; the other company is not a choice to ask for.
      const august = { from: '2026-08', to: '2026-08' };
      expect((await run(directorA, 'payroll.cost', august)).rows).toEqual([]);
      await expect(run(directorA, 'payroll.cost', { entity: runEntity })).rejects.toMatchObject({
        message: 'errors.reports.filter',
      });
      // Two companies: the page opens on both, and offers those with a run to show.
      await t.client.db.insert(roleAssignments).values({
        orgId: t.orgId,
        userId: theirs.userId!,
        roleId: t.id('role:director'),
        scopeType: 'entity',
        scopeRef: fx.entityId,
        effectiveFrom: '2024-04-01',
      });
      const both = await loadActor(t.client.db, { orgId: t.orgId, userId: theirs.userId! });
      const view = await run(both, 'payroll.cost');
      expect(view.filters.entity).toBeUndefined();
      expect(view.rows.find((r) => r.group === 'Total')?.cost).toBe(cost.toString());
      expect(options(view, 'entity')).toEqual([runEntity]);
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
