import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  documents as documentsTable,
  employmentDetails,
  nominees,
  personIdentifiers,
  positionVersions,
} from '@solarhr/db';
import {
  approveRequest,
  NotFoundError,
  ValidationError,
  withScope,
  type Actor,
} from '@solarhr/core';
import { storeDocument } from '@solarhr/core/documents';
import {
  createTemplate,
  dryRunImport,
  exportRecords,
  runImport,
  type ImportSpec,
} from '@solarhr/core/excel';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  careerTimeline,
  computeCompleteness,
  employeeImportSpec,
  issueEmployeeCode,
  issueMissingEmployeeCodes,
  latestEmploymentId,
  listBankAccounts,
  listDirectory,
  listIdentifiers,
  listPersonDocuments,
  PERSON_OWNER,
  personCompleteness,
  readProfile,
  registerPeopleModule,
  registerTimelineSource,
  saveNomination,
  statutoryImportSpec,
  unregisterTimelineSource,
  updateEmploymentDetails,
} from './index';
import { createSeededTestDatabase, seatPerson, type SeededTestDatabase } from './testing';

registerPeopleModule();
const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('employee records (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  const run = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    run(await t.actor(key), work);
  const person = (seat: string) => seatPerson(t, seat);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
  });
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  describe('career timeline', () => {
    afterEach(() => {
      unregisterTimelineSource('test.compensation');
      unregisterTimelineSource('test.restricted');
    });

    it('orders a position change and a manager change from the organisation data', async () => {
      // Sameer (POS-0005, grade L5?) gets a new version of his seat from 2025-07-01: new title, new
      // grade, and he reports to the HR head instead of the engineering head.
      const sameer = person('POS-0005');
      const [seat] = (
        await t.client.pool.query<{ position_id: string }>(
          `select position_id from employments where person_id = $1`,
          [sameer],
        )
      ).rows;
      const db = t.client.db;
      const [current] = await db
        .select()
        .from(positionVersions)
        .where(
          and(
            eq(positionVersions.positionId, seat!.position_id),
            sql`${positionVersions.effectiveTo} is null`,
          ),
        );
      const newGrade = t.id('grade:L3');
      await db
        .update(positionVersions)
        .set({ effectiveTo: '2025-06-30' })
        .where(eq(positionVersions.id, current!.id));
      await db.insert(positionVersions).values({
        orgId: t.orgId,
        positionId: current!.positionId,
        effectiveFrom: '2025-07-01',
        status: 'active',
        title: 'Lead Design Engineer',
        designationId: current!.designationId,
        departmentId: current!.departmentId,
        gradeId: newGrade,
        legalEntityId: current!.legalEntityId,
        locationId: current!.locationId,
        costCentreId: current!.costCentreId,
        reportsToPositionId: (
          await t.client.pool.query<{ id: string }>(
            `select id from positions where code = 'POS-0002'`,
          )
        ).rows[0]!.id,
        changeReason: 'Promotion (test)',
      });

      const timeline = await as('hradmin', (s) => careerTimeline(s, sameer));
      const kinds = timeline.map((entry) => [entry.date, entry.kind]);
      expect(kinds[0]).toEqual(['2024-04-01', 'joined']);
      // Chronological order throughout.
      expect(timeline.map((e) => e.date)).toEqual([...timeline.map((e) => e.date)].sort());
      const changes = timeline.filter((entry) => entry.date === '2025-07-01');
      expect(changes.map((entry) => entry.kind)).toEqual(['title', 'grade', 'manager']);
      expect(changes[0]).toMatchObject({
        from: 'Senior Design Engineer',
        to: 'Lead Design Engineer',
      });
      expect(changes[2]).toMatchObject({ from: 'Farhan Demo-Sheikh', to: 'Kavita Demo-Rao' });
      expect(timeline.every((entry) => entry.source === 'org' && !entry.placeholder)).toBe(true);
    });

    it('takes entries from sources other modules register, with no placeholder until one exists', async () => {
      const sameer = person('POS-0005');
      const before = await as('hradmin', (s) => careerTimeline(s, sameer));
      expect(before.some((entry) => entry.placeholder)).toBe(false);

      registerTimelineSource({
        key: 'test.compensation',
        label: 'Compensation (test)',
        load: async () => [
          {
            date: '2025-01-01',
            kind: 'compensation',
            from: null,
            to: 'Revision',
            detail: 'test-only entry',
          },
        ],
      });
      registerTimelineSource({
        key: 'test.restricted',
        label: 'Restricted source (test)',
        canRead: () => false,
        load: async () => [
          { date: '2025-02-01', kind: 'secret', from: null, to: null, detail: null },
        ],
      });
      const timeline = await as('hradmin', (s) => careerTimeline(s, sameer));
      const added = timeline.find((entry) => entry.source === 'test.compensation');
      expect(added).toMatchObject({ kind: 'compensation', date: '2025-01-01', placeholder: false });
      // It sits in date order among the organisation entries.
      const index = timeline.indexOf(added!);
      expect(timeline[index - 1]!.date <= '2025-01-01').toBe(true);
      expect(timeline[index + 1]!.date >= '2025-01-01').toBe(true);
      // A source the viewer may not read shows as one labelled placeholder, without its data.
      const placeholders = timeline.filter((entry) => entry.placeholder);
      expect(placeholders).toHaveLength(1);
      expect(placeholders[0]).toMatchObject({ source: 'test.restricted', kind: 'restricted' });
      expect(JSON.stringify(timeline)).not.toContain('secret');
    });
  });

  describe('employee codes', () => {
    it('issues a code per entity, never renumbers and fills gaps in bulk', async () => {
      const isha = person('POS-0008'); // DHE, no code yet
      const tarun = person('POS-0011'); // DHP, no code yet
      const ishaEmployment = (await as('hradmin', (s) => latestEmploymentId(s, isha)))!;
      const first = await as('hradmin', (s) => issueEmployeeCode(s, ishaEmployment));
      // DHE codes 1 to 7 were seeded.
      expect(first).toMatchObject({ employeeCode: 'DHE0008', issued: true });
      // Asking again returns the same code: nothing is renumbered or reused.
      const again = await as('hradmin', (s) => issueEmployeeCode(s, ishaEmployment));
      expect(again).toMatchObject({ employeeCode: 'DHE0008', issued: false });

      const bulk = await as('hradmin', (s) => issueMissingEmployeeCodes(s));
      expect(bulk.issued.map((row) => [row.personId, row.employeeCode])).toEqual([
        [person('POS-0012'), 'DHP0001'], // joined first
        [tarun, 'DHP0002'],
      ]);
      // Nothing left to issue; a second bulk run changes nothing.
      expect((await as('hradmin', (s) => issueMissingEmployeeCodes(s))).issued).toEqual([]);
      const rows = await t.client.db.select().from(employmentDetails);
      const codes = rows.map((row) => row.employeeCode).filter(Boolean);
      expect(new Set(codes).size).toBe(codes.length);
    });

    it('needs the employment permission in scope', async () => {
      const tarunEmployment = (await as('hradmin', (s) =>
        latestEmploymentId(s, person('POS-0011')),
      ))!;
      // An HR executive for DHE cannot reach a DHP person.
      expect(
        await errorOf(as('hrexec', (s) => issueEmployeeCode(s, tarunEmployment))),
      ).toBeInstanceOf(NotFoundError);
      // An employee cannot issue codes.
      expect(
        await errorOf(as('employee', (s) => issueEmployeeCode(s, tarunEmployment))),
      ).toBeInstanceOf(NotFoundError);
    });

    it('validates job facts', async () => {
      const employment = (await as('hradmin', (s) => latestEmploymentId(s, person('POS-0009'))))!;
      expect(
        await errorOf(
          as('hradmin', (s) => updateEmploymentDetails(s, employment, { exitDate: '2020-01-01' })),
        ),
      ).toBeInstanceOf(ValidationError);
      await as('hradmin', (s) =>
        updateEmploymentDetails(s, employment, { confirmationDate: '2024-11-01' }),
      );
      const profile = await as('hradmin', (s) => readProfile(s, person('POS-0009')));
      expect(profile.summary.confirmationDate).toBe('2024-11-01');
    });
  });

  describe('nominees', () => {
    it('require shares that total 100 % per nomination type', async () => {
      const target = person('POS-0003'); // no PF nomination yet
      const family = { fullName: 'Latha Demo-Iyer', relation: 'Mother' };
      const bad = (shareA: number, shareB: number) =>
        as('hradmin', (s) =>
          saveNomination(s, target, {
            nominationType: 'pf',
            effectiveFrom: '2026-01-01',
            nominees: [
              { ...family, shareBp: shareA },
              { fullName: 'Meena Demo-Iyer', relation: 'Sister', shareBp: shareB },
            ],
          }),
        );
      expect(await errorOf(bad(5000, 4000))).toMatchObject({ code: 'errors.people.nomineeTotal' });
      expect(await errorOf(bad(6000, 6000))).toMatchObject({ code: 'errors.people.nomineeTotal' });
      expect(await errorOf(bad(0, 10000))).toBeInstanceOf(ValidationError);
      // Thirds are written in basis points without floats.
      await as('hradmin', (s) =>
        saveNomination(s, target, {
          nominationType: 'gratuity',
          effectiveFrom: '2026-01-01',
          nominees: [
            { ...family, shareBp: 3333 },
            { fullName: 'Meena Demo-Iyer', relation: 'Sister', shareBp: 3333 },
            { fullName: 'Ravi Demo-Iyer', relation: 'Brother', shareBp: 3334 },
          ],
        }),
      );
      await bad(5000, 5000);
      const profile = await as('hradmin', (s) => readProfile(s, target));
      expect(profile.level === 'full' && profile.nominations.pf.map((n) => n.shareBp)).toEqual([
        5000, 5000,
      ]);
      // A new nomination closes the old rows: history stays, only the new set is in force.
      await as('hradmin', (s) =>
        saveNomination(s, target, {
          nominationType: 'pf',
          effectiveFrom: '2026-03-01',
          nominees: [{ ...family, shareBp: 10000 }],
        }),
      );
      const rows = await t.client.db
        .select()
        .from(nominees)
        .where(and(eq(nominees.personId, target), eq(nominees.nominationType, 'pf')));
      expect(rows).toHaveLength(3);
      expect(rows.filter((row) => row.effectiveTo === null)).toHaveLength(1);
    });

    it('are also guarded by the database at commit', async () => {
      const target = person('POS-0007');
      await expect(
        t.client.db.transaction(async (tx) => {
          await tx.insert(nominees).values([
            {
              orgId: t.orgId,
              personId: target,
              nominationType: 'insurance',
              fullName: 'A',
              relation: 'Mother',
              shareBp: 3000,
              effectiveFrom: '2026-01-01',
            },
            {
              orgId: t.orgId,
              personId: target,
              nominationType: 'insurance',
              fullName: 'B',
              relation: 'Father',
              shareBp: 3000,
              effectiveFrom: '2026-01-01',
            },
          ]);
        }),
      ).rejects.toThrow();
    });
  });

  describe('completeness and the directory', () => {
    it('lists what is missing, flags what blocks payroll and filters the directory', async () => {
      const tarun = await as('hradmin', (s) => personCompleteness(s, person('POS-0011')));
      expect(tarun.missing).toEqual(
        expect.arrayContaining(['bankAccount', 'currentAddress', 'emergencyContact']),
      );
      expect(tarun.blocking).toEqual(expect.arrayContaining(['bankAccount']));
      expect(tarun.complete).toBe(false);
      // Sameer has a PAN, a bank account and a code but no emergency contact.
      const sameer = await as('hradmin', (s) => personCompleteness(s, person('POS-0005')));
      expect(sameer.missing).toContain('emergencyContact');
      expect(sameer.blocking).toEqual([]);

      const incomplete = await as('hradmin', (s) => listDirectory(s, { incompleteOnly: true }));
      expect(incomplete.length).toBeGreaterThan(0);
      expect(incomplete.every((row) => row.missing!.length > 0)).toBe(true);
      const noBank = await as('hradmin', (s) => listDirectory(s, { missing: 'bankAccount' }));
      expect(noBank.map((row) => row.positionCode).sort()).toEqual([
        'POS-0007',
        'POS-0008',
        'POS-0011',
      ]);
      // A pending request counts as entered: Isha's bank account is no longer missing.
      await as('hrexec', async (s) => {
        const { proposeBankAccount } = await import('./sealed');
        await proposeBankAccount(s, person('POS-0008'), {
          accountHolderName: 'Isha Demo-Banerjee',
          bankName: 'Demo Bank (invented)',
          ifsc: 'DEMO0001234',
          accountNumber: '445566778899',
          effectiveFrom: '2026-04-01',
        });
      });
      expect(
        (await as('hradmin', (s) => personCompleteness(s, person('POS-0008')))).missing,
      ).not.toContain('bankAccount');
      // A manager gets no completeness for the reduced record.
      expect(
        await errorOf(as('manager', (s) => personCompleteness(s, person('POS-0005')))),
      ).toBeInstanceOf(NotFoundError);
    });

    it('searches by name, code, title and department, and filters by department, grade, entity and status', async () => {
      const find = (filter: Parameters<typeof listDirectory>[1]) =>
        as('hradmin', (s) => listDirectory(s, filter)).then((rows) =>
          rows.map((row) => row.positionCode).sort(),
        );
      expect(await find({ q: 'sameer' })).toEqual(['POS-0005']);
      expect(await find({ q: 'DHE0001' })).toEqual(['POS-0001']);
      expect(await find({ q: 'human resources' })).toEqual(['POS-0002', 'POS-0003']);
      expect(await find({ legalEntityIds: [t.id('entity:DHP')] })).toEqual([
        'POS-0011',
        'POS-0012',
      ]);
      expect(await find({ departmentIds: [t.id('department:FIN')] })).toEqual([
        'POS-0008',
        'POS-0009',
      ]);
      expect(await find({ statuses: ['exited'] })).toEqual([]);
      const rows = await as('hradmin', (s) => listDirectory(s, { q: 'farhan' }));
      expect(rows[0]).toMatchObject({
        fullName: 'Farhan Demo-Sheikh',
        managerName: 'Ananya Demo-Sen',
        status: 'active',
      });
      // No identifier ever appears in a directory row.
      expect(JSON.stringify(await as('hradmin', (s) => listDirectory(s)))).not.toMatch(
        /ZZZP|valueEnc|accountEnc/,
      );
    });

    it('counts people who left as having nothing missing', async () => {
      const lakshmi = person('POS-0007');
      await t.client.pool.query(
        `update employments set end_date = '2025-12-31' where person_id = $1`,
        [lakshmi],
      );
      const rows = await as('hradmin', (s) => listDirectory(s, { statuses: ['exited'] }));
      expect(rows.map((row) => row.positionCode)).toEqual(['POS-0007']);
      expect(rows[0]!.missing).toEqual([]);
      const result = await as('hradmin', (s) => computeCompleteness(s, [lakshmi]));
      expect(result.get(lakshmi)!.complete).toBe(true);
      await t.client.pool.query(`update employments set end_date = null where person_id = $1`, [
        lakshmi,
      ]);
    });
  });

  describe('documents', () => {
    it("lists a person's documents with their expiry state", async () => {
      const target = person('POS-0005');
      const deps = { store: storage.store };
      const bytes = Buffer.from('%PDF-1.4\n% test file\n%%EOF');
      const today = new Date().toISOString().slice(0, 10);
      const plus = (days: number) =>
        new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
      const store = (title: string, expiresOn: string) =>
        as('hradmin', (s) =>
          storeDocument(
            s,
            {
              typeKey: 'medical_fitness',
              ownerEntityType: PERSON_OWNER,
              ownerEntityId: target,
              subjectUserId: target,
              legalEntityId: t.id('entity:DHE'),
              departmentId: t.id('department:ENG'),
              title,
              fileName: 'fit.pdf',
              mediaType: 'application/pdf',
              bytes,
              expiresOn,
            },
            deps,
          ),
        );
      await store('Fitness valid', plus(400));
      await store('Fitness expiring', plus(20));
      await store('Fitness expired', plus(-5));
      const listed = await as('hradmin', (s) => listPersonDocuments(s, target));
      const byTitle = Object.fromEntries(listed.map((row) => [row.title, row.expiry]));
      expect(byTitle).toEqual({
        'Fitness valid': 'valid',
        'Fitness expiring': 'expiring',
        'Fitness expired': 'expired',
      });
      // An expired document shows up as an item of the completeness list.
      expect((await as('hradmin', (s) => personCompleteness(s, target))).missing).toContain(
        'expiredDocument',
      );
      // The employee sees their own documents; a manager's reduced view has none.
      expect(await as('employee', (s) => listPersonDocuments(s, target))).toHaveLength(3);
      expect(await errorOf(as('manager', (s) => listPersonDocuments(s, target)))).toBeInstanceOf(
        NotFoundError,
      );
      const stored = await t.client.db
        .select()
        .from(documentsTable)
        .where(eq(documentsTable.ownerEntityId, target));
      expect(stored.every((row) => row.subjectUserId === target)).toBe(true);
    });
  });

  describe('Excel import and update', () => {
    const load = async (bytes: Uint8Array) => {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Buffer.from(bytes) as never);
      return workbook;
    };
    /** A workbook from the spec's template with the given rows written over the example row. */
    async function book(actorKey: string, spec: ImportSpec, rows: Record<string, string>[]) {
      const template = await as(actorKey, (s) => createTemplate(s, spec));
      const workbook = await load(template);
      const sheet = workbook.getWorksheet(spec.sheetName ?? 'Data')!;
      const headers = new Map<string, number>();
      sheet.getRow(1).eachCell((cell, col) => headers.set(String(cell.value), col));
      rows.forEach((values, index) => {
        const row = sheet.getRow(2 + index);
        for (const [header, value] of Object.entries(values))
          row.getCell(headers.get(header)!).value = value;
        row.commit();
      });
      return Buffer.from(await workbook.xlsx.writeBuffer());
    }
    const asActor = async (key: string) => t.actor(key);

    it('updates master data with a row-level error and a corrected re-upload, all or nothing', async () => {
      const wrong = await book('hradmin', employeeImportSpec, [
        {
          'Employee code': 'DHE0005',
          'Date of birth': '1991-02-12',
          Mobile: '98765 43210',
          'Emergency contact name': 'Anita Demo-Patil',
          'Emergency contact relation': 'Mother',
          'Emergency contact mobile': '98765 00001',
        },
        { 'Employee code': 'DHE9999', Gender: 'female' },
        { 'Work email': 'manager@demo.solarhr.test', Mobile: 'not a number' },
      ]);
      const dry = await as('hradmin', (s) =>
        dryRunImport(s, employeeImportSpec, { fileName: 'update.xlsx', bytes: wrong }),
      );
      expect(dry.ok).toBe(false);
      const rows = dry.errors.map((error) => [error.row, error.column]);
      expect(rows).toEqual(
        expect.arrayContaining([
          [3, 'employeeCode'],
          [4, 'phone'],
        ]),
      );
      expect(dry.annotated).not.toBeNull();
      // All or nothing: committing the faulty file changes no record.
      const refused = await runImport(t.client.db, await asActor('hradmin'), employeeImportSpec, {
        fileName: 'update.xlsx',
        bytes: wrong,
      });
      expect(refused.status).toBe('rejected');
      expect(
        (await as('hradmin', (s) => readProfile(s, person('POS-0005')))).level === 'full' && true,
      ).toBe(true);
      const sameer = await as('hradmin', (s) => readProfile(s, person('POS-0005')));
      expect(sameer.level === 'full' && sameer.emergencyContacts).toEqual([]);

      const fixed = await book('hradmin', employeeImportSpec, [
        {
          'Employee code': 'DHE0005',
          'Date of birth': '1991-02-12',
          Mobile: '98765 43210',
          'Emergency contact name': 'Anita Demo-Patil',
          'Emergency contact relation': 'Mother',
          'Emergency contact mobile': '98765 00001',
        },
        {
          'Employee code': 'DHE0006',
          Gender: 'female',
          'Current address line 1': '5 Sample Lane',
          City: 'Pune',
          'State code': 'MH',
          Pincode: '411001',
        },
      ]);
      const ok = await runImport(t.client.db, await asActor('hradmin'), employeeImportSpec, {
        fileName: 'update-fixed.xlsx',
        bytes: fixed,
      });
      expect(ok.status).toBe('committed');
      if (ok.status === 'committed') expect(ok.summary).toMatchObject({ updated: 2, unchanged: 0 });
      const after = await as('hradmin', (s) => readProfile(s, person('POS-0005')));
      expect(after.level === 'full' && after.emergencyContacts.map((c) => c.fullName)).toEqual([
        'Anita Demo-Patil',
      ]);
      expect(after.level === 'full' && after.summary.phone).toBe('+919876543210');
      // The same file again is a no-op; the same content in another file changes nothing.
      const again = await runImport(t.client.db, await asActor('hradmin'), employeeImportSpec, {
        fileName: 'update-fixed.xlsx',
        bytes: fixed,
      });
      expect(again.status).toBe('already_imported');
      const copy = await book('hradmin', employeeImportSpec, [
        {
          'Employee code': 'DHE0005',
          'Date of birth': '1991-02-12',
          Mobile: '98765 43210',
          'Emergency contact name': 'Anita Demo-Patil',
          'Emergency contact relation': 'Mother',
          'Emergency contact mobile': '98765 00001',
        },
      ]);
      const same = await runImport(t.client.db, await asActor('hradmin'), employeeImportSpec, {
        fileName: 'copy.xlsx',
        bytes: copy,
      });
      expect(same.status === 'committed' && same.summary).toMatchObject({
        updated: 0,
        unchanged: 1,
      });
      const afterCopy = await as('hradmin', (s) => readProfile(s, person('POS-0005')));
      expect(afterCopy.level === 'full' && afterCopy.emergencyContacts).toHaveLength(1);
    });

    it('keeps the importer to their scope', async () => {
      const file = await book('hrexec', employeeImportSpec, [
        { 'Employee code': 'DHP0001', Gender: 'female' },
      ]);
      const dry = await as('hrexec', (s) =>
        dryRunImport(s, employeeImportSpec, { fileName: 'scope.xlsx', bytes: file }),
      );
      expect(dry.ok).toBe(false);
      expect(dry.errors[0]!.message).toContain('No person with this employee code in your scope');
      expect(
        await errorOf(as('employee', (s) => createTemplate(s, employeeImportSpec))),
      ).toBeDefined();
    });

    it('turns imported identifiers and bank details into pending requests, never current values', async () => {
      const file = await book('hrexec', statutoryImportSpec, [
        {
          'Employee code': 'DHE0005',
          PAN: 'JKLMN3456P',
          UAN: '100200300400',
          'Account holder name': 'Sameer Demo-Patil',
          'Bank name': 'Demo Bank (invented)',
          IFSC: 'DEMO0001234',
          'Account number': '778899001122',
          'Effective from': '2026-07-01',
        },
        { 'Employee code': 'DHE0006', PAN: 'JKLMN3456P' },
      ]);
      const dry = await as('hrexec', (s) =>
        dryRunImport(s, statutoryImportSpec, { fileName: 'ids.xlsx', bytes: file }),
      );
      // The same PAN twice in one file is a row error.
      expect(dry.errors.map((e) => [e.row, e.column])).toEqual([[3, 'pan']]);

      const good = await book('hrexec', statutoryImportSpec, [
        {
          'Employee code': 'DHE0005',
          PAN: 'JKLMN3456P',
          UAN: '100200300400',
          'Account holder name': 'Sameer Demo-Patil',
          'Bank name': 'Demo Bank (invented)',
          IFSC: 'DEMO0001234',
          'Account number': '778899001122',
          'Effective from': '2026-07-01',
        },
      ]);
      const outcome = await runImport(t.client.db, await asActor('hrexec'), statutoryImportSpec, {
        fileName: 'ids-good.xlsx',
        bytes: good,
      });
      expect(outcome.status).toBe('committed');
      if (outcome.status === 'committed')
        expect(outcome.summary).toEqual({ requested: 3, unchanged: 0 });

      const sameer = person('POS-0005');
      const ids = await as('hradmin', (s) => listIdentifiers(s, sameer));
      // The value in force did not change; the imported ones wait for a second person.
      expect(ids.kinds.pan.current!.masked).not.toContain('3456P');
      expect(ids.kinds.pan.pending?.masked).toBe('XXXXXX456P');
      expect(ids.kinds.uan.pending).not.toBeNull();
      const bank = await as('hradmin', (s) => listBankAccounts(s, sameer));
      expect(bank.pending?.masked).toBe('XXXXXX1122');
      // The importer is the maker: they cannot approve; a second person can, and only then it is current.
      const requestId = ids.kinds.pan.pending!.approvalRequestId!;
      expect(await errorOf(as('hrexec', (s) => approveRequest(s, requestId)))).toBeDefined();
      await as('hradmin', (s) => approveRequest(s, requestId));
      expect(
        (await as('hradmin', (s) => listIdentifiers(s, sameer))).kinds.pan.current!.masked,
      ).toBe('XXXXXX456P');
      // Importing the same values again, in another file, requests nothing new.
      const repeat = await book('hrexec', statutoryImportSpec, [
        {
          'Employee code': 'DHE0005',
          PAN: 'JKLMN3456P',
          UAN: '100200300400',
          'Account holder name': 'Sameer Demo-Patil',
          'Bank name': 'Demo Bank (invented)',
          IFSC: 'DEMO0001234',
          'Account number': '778899001122',
        },
      ]);
      const second = await runImport(t.client.db, await asActor('hrexec'), statutoryImportSpec, {
        fileName: 'again.xlsx',
        bytes: repeat,
      });
      expect(second.status === 'committed' && second.summary).toEqual({
        requested: 0,
        unchanged: 3,
      });
      const pendingCount = await t.client.db
        .select()
        .from(personIdentifiers)
        .where(
          and(eq(personIdentifiers.personId, sameer), eq(personIdentifiers.status, 'pending')),
        );
      expect(pendingCount).toHaveLength(1); // the UAN is still waiting
    });

    it('exports identifiers masked unless the caller may reveal them, and audits every reveal', async () => {
      const read = async (key: string) => {
        const result = await as(key, (s) => exportRecords(s, statutoryImportSpec));
        const workbook = await load(result.bytes);
        const sheet = workbook.getWorksheet('Statutory')!;
        const text: string[] = [];
        sheet.eachRow((row) => text.push(JSON.stringify(row.values)));
        return { text: text.join('\n'), revealed: result.revealed };
      };
      const hr = await read('hradmin');
      expect(hr.revealed).toBe(true);
      expect(hr.text).toContain('JKLMN3456P'); // PAN of Sameer: HR holds the reveal permission
      // Payroll holds PAN and bank reveal but not Aadhaar: Aadhaar columns stay masked.
      const payroll = await read('payroll');
      expect(payroll.text).toContain('JKLMN3456P');
      expect(payroll.text).not.toMatch(/9999000/);
      // A manager exports only their own row (self scope), always masked: no reveal permission.
      const manager = await read('manager');
      expect(manager.revealed).toBe(false);
      expect(manager.text).not.toContain('JKLMN3456P');
      expect(manager.text).not.toMatch(/ZZZP/);
      expect(manager.text.split('\n').length).toBeLessThanOrEqual(3);
      const reveals = await t.client.db
        .select()
        .from(auditLog)
        .where(
          and(eq(auditLog.action, 'reveal'), sql`${auditLog.metadata}->>'reason' = 'Excel export'`),
        );
      expect(reveals.length).toBeGreaterThan(0);
    });
  });
});
