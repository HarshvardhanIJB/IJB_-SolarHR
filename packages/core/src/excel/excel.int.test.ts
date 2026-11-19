import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, count, eq, inArray } from '@solarhr/db/orm';
import { auditLog, departments, importRuns, type Database } from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { withScope } from '../access/scope';
import { AccessDeniedError, ValidationError } from '../errors';
import { corePermissions } from '../access/permissions';
import { departmentsResource } from '../resources';
import { departmentImportSpec } from './departments';
import { createTemplate, dryRunImport, exportRecords, runImport } from './run';
import { defineImportSpec } from './spec';
import { ISSUES_HEADER } from './spec';

const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

async function load(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes) as never);
  return workbook;
}
const save = async (workbook: ExcelJS.Workbook) => Buffer.from(await workbook.xlsx.writeBuffer());

describe.skipIf(!gate.available)('Excel kit (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, await t.actor(key), work);
  const departmentCount = async () =>
    (await db.select({ n: count() }).from(departments).where(eq(departments.orgId, t.orgId)))[0]!.n;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
  });
  afterAll(async () => {
    await t?.drop();
  });

  it('generates a template with notes, dropdowns, an example row and a hidden spec sheet', async () => {
    const bytes = await as('hradmin', async (s) => createTemplate(s, departmentImportSpec));
    const workbook = await load(bytes);
    const data = workbook.getWorksheet('Data')!;
    expect(data.getRow(1).values).toEqual([undefined, 'Code', 'Name', 'Parent code', 'Active']);
    expect(String(data.getCell('A1').note)).toContain('Required');
    expect(data.getRow(2).values).toEqual([
      undefined,
      'EXAMPLE-01',
      'Example department',
      undefined,
      'Yes',
    ]);
    expect(data.getCell('D5').dataValidation?.type).toBe('list'); // Active: Yes / No
    expect(data.getCell('C5').dataValidation?.type).toBe('list'); // Parent code: existing departments
    expect(workbook.getWorksheet('Instructions')).toBeDefined();
    const meta = workbook.getWorksheet('_spec')!;
    expect(meta.state).toBe('veryHidden');
    expect(meta.getCell('B1').value).toBe('core.departments');
    expect(Number(meta.getCell('B2').value)).toBe(departmentImportSpec.version);
    // Only people who may import get the template.
    expect(
      await errorOf(as('employee', async (s) => createTemplate(s, departmentImportSpec))),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('round-trips: export, edit, dry run with row-level errors, atomic commit, no duplicates on re-import', async () => {
    const exported = await as('hradmin', async (s) => exportRecords(s, departmentImportSpec));
    expect(exported.rows).toBe(14);
    const base = await load(exported.bytes);
    const sheet = base.getWorksheet('Data')!;
    const rowOf = (code: string) => {
      let found = 0;
      sheet.eachRow((row, n) => {
        if (n > 1 && row.getCell(1).value === code) found = n;
      });
      return found;
    };

    // An unchanged export imports as "unchanged" and changes nothing.
    const unchanged = await runImport(db, await t.actor('hradmin'), departmentImportSpec, {
      fileName: 'export.xlsx',
      bytes: exported.bytes,
    });
    expect(unchanged).toMatchObject({
      status: 'committed',
      summary: { created: 0, updated: 0, unchanged: 14 },
    });
    expect(await departmentCount()).toBe(14);

    // Edit: rename HR; add a child listed before its parent.
    const good = await load(exported.bytes);
    const goodSheet = good.getWorksheet('Data')!;
    goodSheet.getCell(`B${rowOf('HR')}`).value = 'People & Culture';
    goodSheet.addRow(['SOLAR-OPS', 'Solar Operations', 'SOLAR-HQ', 'Yes']);
    goodSheet.addRow(['SOLAR-HQ', 'Solar Headquarters', undefined, 'Yes']);
    const goodBytes = await save(good);

    // Same edit plus every kind of mistake.
    const bad = await load(goodBytes);
    const badSheet = bad.getWorksheet('Data')!;
    const first = badSheet.rowCount + 1; // 18
    badSheet.addRow(['ENG', 'Duplicate of an existing code', undefined, 'Yes']); // duplicate within the file
    badSheet.addRow(['BADPARENT', 'Orphan', 'NOPE', 'Yes']); // parent not found
    badSheet.addRow(['X', undefined, undefined, 'Yes']); // short code, name missing
    badSheet.addRow(['FORMULA1', undefined, undefined, 'Yes']);
    badSheet.getCell(`B${first + 3}`).value = { formula: '1+1', result: 2 }; // formula cell
    badSheet.addRow(['INJECT1', "=cmd|' /C calc'!A0", undefined, 'Yes']); // formula-like text
    badSheet.addRow(['BOOL1', 'Fine', undefined, 'maybe']); // bad Yes/No
    badSheet.getCell(`C${rowOf('PROJ')}`).value = 'SITE'; // PROJ under its own child: a loop
    const badBytes = await save(bad);

    const report = await as('hradmin', async (s) =>
      dryRunImport(s, departmentImportSpec, { fileName: 'bad.xlsx', bytes: badBytes }),
    );
    expect(report.ok).toBe(false);
    const where = report.errors.map((e) => `${e.row}:${e.column}`);
    expect(where).toEqual(
      expect.arrayContaining([
        `${first}:code`, // duplicate
        `${first + 1}:parentCode`, // no such parent
        `${first + 2}:code`, // too short
        `${first + 2}:name`, // required
        `${first + 3}:name`, // formula
        `${first + 4}:name`, // formula-like
        `${first + 5}:active`, // not Yes/No
        `${rowOf('PROJ')}:parentCode`, // loop
      ]),
    );
    expect(report.errors.find((e) => e.row === first + 3)?.code).toBe('excel.row.formula');
    expect(report.errors.find((e) => e.row === first + 4)?.code).toBe('excel.row.formulaLike');
    expect(report.errors.every((e) => e.message.length > 0)).toBe(true);
    // Nothing was written by a dry run.
    expect(await departmentCount()).toBe(14);

    // The annotated workbook marks each problem and can be corrected and uploaded again.
    const annotated = await load(report.annotated!);
    const marked = annotated.getWorksheet('Data')!;
    const issuesColumn = marked.getRow(1).values as unknown[];
    expect(issuesColumn).toContain(ISSUES_HEADER);
    const issuesCol = issuesColumn.indexOf(ISSUES_HEADER);
    expect(String(marked.getCell(first + 1, issuesCol).value)).toContain('NOPE');
    expect(marked.getCell(first + 2, 2).fill).toMatchObject({ type: 'pattern' });
    // No formula survives into the annotated file, and the injection string is escaped text.
    expect(marked.getCell(first + 3, 2).value).toBe("'=1+1");
    expect(marked.getCell(first + 4, 2).value).toBe("'=cmd|' /C calc'!A0");
    expect(annotated.getWorksheet('_spec')?.state).toBe('veryHidden');
    // Uploading the annotated file as it is gives the same errors (the Issues column is ignored).
    const again = await as('hradmin', async (s) =>
      dryRunImport(s, departmentImportSpec, {
        fileName: 'annotated.xlsx',
        bytes: report.annotated!,
      }),
    );
    expect(again.errors.map((e) => `${e.row}:${e.column}`).sort()).toEqual(where.sort());

    // A file with errors commits nothing, and records nothing.
    const rejected = await runImport(db, await t.actor('hradmin'), departmentImportSpec, {
      fileName: 'bad.xlsx',
      bytes: badBytes,
    });
    expect(rejected.status).toBe('rejected');
    expect(await departmentCount()).toBe(14);
    expect(
      (await db.select().from(importRuns).where(eq(importRuns.fileSha256, report.fileSha256)))
        .length,
    ).toBe(0);

    // The corrected file commits all rows in one transaction, in dependency order.
    const committed = await runImport(db, await t.actor('hradmin'), departmentImportSpec, {
      fileName: 'good.xlsx',
      bytes: goodBytes,
    });
    expect(committed).toMatchObject({
      status: 'committed',
      summary: { created: 2, updated: 1, unchanged: 13 },
    });
    expect(await departmentCount()).toBe(16);
    const rows = await db
      .select()
      .from(departments)
      .where(
        and(
          eq(departments.orgId, t.orgId),
          inArray(departments.code, ['SOLAR-OPS', 'SOLAR-HQ', 'HR']),
        ),
      );
    const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
    expect(byCode['SOLAR-OPS']!.parentId).toBe(byCode['SOLAR-HQ']!.id);
    expect(byCode['HR']!.name).toBe('People & Culture');
    const audited = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.orgId, t.orgId),
          inArray(auditLog.action, ['excel.import.commit', 'create', 'update']),
        ),
      );
    expect(audited.filter((a) => a.action === 'excel.import.commit')).toHaveLength(2); // unchanged export + this one
    expect(audited.some((a) => a.entityType === 'core.department' && a.action === 'create')).toBe(
      true,
    );

    // The same file again: no duplicates, the earlier run is returned.
    const repeat = await runImport(db, await t.actor('hradmin'), departmentImportSpec, {
      fileName: 'good.xlsx',
      bytes: goodBytes,
    });
    expect(repeat.status).toBe('already_imported');
    if (repeat.status === 'already_imported' && committed.status === 'committed')
      expect(repeat.runId).toBe(committed.runId);
    expect(await departmentCount()).toBe(16);
    // Even a re-saved copy of the same data (different bytes, different key) cannot duplicate: rows match by code.
    const copy = await load(goodBytes);
    copy.getWorksheet('Data')!.getCell('E1').value = 'Reviewer notes';
    const resaved = await save(copy);
    const third = await runImport(db, await t.actor('hradmin'), departmentImportSpec, {
      fileName: 'resaved.xlsx',
      bytes: resaved,
    });
    expect(third).toMatchObject({
      status: 'committed',
      summary: { created: 0, updated: 0, unchanged: 16 },
    });
    expect(await departmentCount()).toBe(16);

    // Two concurrent uploads of one new file: one commit, one "already imported".
    const concurrent = await load(goodBytes);
    concurrent.getWorksheet('Data')!.addRow(['RACE-1', 'Race department', undefined, 'Yes']);
    const raceBytes = await save(concurrent);
    const actor = await t.actor('hradmin');
    const results = await Promise.all([
      runImport(db, actor, departmentImportSpec, { fileName: 'race.xlsx', bytes: raceBytes }),
      runImport(db, actor, departmentImportSpec, { fileName: 'race.xlsx', bytes: raceBytes }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['already_imported', 'committed']);
    expect(await departmentCount()).toBe(17);

    // Permission: employees cannot import or export departments.
    expect(
      await errorOf(
        as('employee', async (s) =>
          dryRunImport(s, departmentImportSpec, { fileName: 'x.xlsx', bytes: goodBytes }),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('concurrent uploads of one file commit once even when the first commit is slow', async () => {
    // Regression: the second upload used to fail on the departments' unique code instead of
    // being recognised as the same import, whenever the first commit was still open.
    const slow = defineImportSpec<{ created: number; updated: number; unchanged: number }>({
      ...departmentImportSpec,
      key: 'test.departments_slow',
      async commit(ctx, rows) {
        const summary = await departmentImportSpec.commit(ctx, rows);
        await new Promise((resolve) => setTimeout(resolve, 400));
        return summary;
      },
    });
    const book = await load(await as('hradmin', async (s) => createTemplate(s, slow)));
    book.getWorksheet('Data')!.getRow(3).values = ['SLOW-1', 'Slow department', undefined, 'Yes'];
    const bytes = await save(book);
    const actor = await t.actor('hradmin');
    const before = await departmentCount();
    const results = await Promise.all(
      [1, 2, 3].map(() => runImport(db, actor, slow, { fileName: 'slow.xlsx', bytes })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      'already_imported',
      'already_imported',
      'committed',
    ]);
    expect(await departmentCount()).toBe(before + 1);
  });

  it('commits all rows or none', async () => {
    const failing = defineImportSpec<{ created: number }>({
      ...departmentImportSpec,
      key: 'test.departments_fail_midway',
      async commit(ctx, rows) {
        // Write the first row, then fail: the first write must roll back with everything else.
        await ctx.s.create(departmentsResource, {
          code: `ATOMIC-${rows.length}`,
          name: 'Written before the failure',
          active: true,
        });
        throw new Error('boom');
      },
    });
    const bytes = await as('hradmin', async (s) => createTemplate(s, failing));
    const book = await load(bytes);
    book.getWorksheet('Data')!.addRow(['ATOMIC-A', 'A', undefined, 'Yes']);
    const before = await departmentCount();
    await expect(
      runImport(db, await t.actor('hradmin'), failing, {
        fileName: 'a.xlsx',
        bytes: await save(book),
      }),
    ).rejects.toThrow('boom');
    expect(await departmentCount()).toBe(before);
    expect(
      (
        await db
          .select()
          .from(importRuns)
          .where(eq(importRuns.specKey, 'test.departments_fail_midway'))
      ).length,
    ).toBe(0);
  });

  it('neutralises formula-like cells on export, masks sensitive columns, and logs reveals', async () => {
    const people = defineImportSpec({
      key: 'test.people',
      version: 1,
      title: 'People (test)',
      permissions: {
        import: corePermissions['core.department.manage'],
        export: corePermissions['core.department.read'],
        reveal: 'sensitive.pan.reveal',
      },
      columns: [
        { key: 'name', header: 'Name', type: 'text', required: true, example: 'Example Person' },
        {
          key: 'pan',
          header: 'PAN',
          type: 'text',
          sensitive: true,
          example: 'AAAAA0000A',
          maxLength: 10,
        },
        { key: 'ctc', header: 'Annual CTC (₹)', type: 'money', example: 1200000 },
      ],
      commit: async () => ({}),
      exportRows: async () => [
        { name: '=HYPERLINK("http://evil.example","click")', pan: 'ABCDE1234F', ctc: 120000050n },
        { name: '+91 90000 00000', pan: 'FGHIJ5678K', ctc: undefined },
        { name: '-2+3', pan: undefined, ctc: undefined },
        { name: '@SUM(A1)', pan: undefined, ctc: undefined },
        { name: 'Plain Name', pan: undefined, ctc: undefined },
      ],
    });
    const masked = await as('director', async (s) => exportRecords(s, people));
    expect(masked.revealed).toBe(false);
    const sheet = (await load(masked.bytes)).getWorksheet('Data')!;
    const cell = (row: number, col: number) => sheet.getCell(row, col).value;
    // Nothing in the file is a formula; risky strings carry the escape.
    sheet.eachRow((row) =>
      row.eachCell((c) =>
        expect(typeof c.value === 'object' && c.value !== null && 'formula' in c.value).toBe(false),
      ),
    );
    expect(cell(2, 1)).toBe(`'=HYPERLINK("http://evil.example","click")`);
    expect(cell(3, 1)).toBe("'+91 90000 00000");
    expect(cell(4, 1)).toBe("'-2+3");
    expect(cell(5, 1)).toBe("'@SUM(A1)");
    expect(cell(6, 1)).toBe('Plain Name');
    // PAN is masked, money is written in rupees.
    expect(cell(2, 2)).toBe('XXXXXX234F');
    expect(cell(2, 3)).toBe('1200000.50');

    const revealed = await as('hradmin', async (s) => exportRecords(s, people));
    expect(revealed.revealed).toBe(true);
    expect((await load(revealed.bytes)).getWorksheet('Data')!.getCell(2, 2).value).toBe(
      'ABCDE1234F',
    );
    const exports = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.orgId, t.orgId),
          eq(auditLog.action, 'excel.export'),
          eq(auditLog.entityId, 'test.people'),
        ),
      );
    expect(
      exports
        .map((e) => (e.metadata as { sensitiveColumnsRevealed: boolean }).sensitiveColumnsRevealed)
        .sort(),
    ).toEqual([false, true]);

    // Importing the masked file back does not overwrite the value: the masked cell is ignored with a warning.
    const dry = await as('hradmin', async (s) =>
      dryRunImport(s, people, { fileName: 'masked.xlsx', bytes: masked.bytes }),
    );
    expect(
      dry.warnings.some((w) => w.code === 'excel.row.maskedIgnored' && w.column === 'pan'),
    ).toBe(true);
    // The escaped formula text is refused rather than stored.
    expect(
      dry.errors.some(
        (e) => e.row === 2 && e.column === 'name' && e.code === 'excel.row.formulaLike',
      ),
    ).toBe(true);
    // "+91 …" and "-2+3" come back as the original text.
    expect(dry.errors.some((e) => e.row === 3 || e.row === 4)).toBe(false);
  });

  it('enforces limits on size, rows and columns', async () => {
    const tiny = defineImportSpec({
      ...departmentImportSpec,
      key: 'test.departments_tiny',
      limits: { maxRows: 3, maxColumns: 4, maxFileBytes: 200_000 },
    });
    const book = await load(await as('hradmin', async (s) => createTemplate(s, tiny)));
    const sheet = book.getWorksheet('Data')!;
    for (let i = 0; i < 5; i++) {
      sheet.getRow(3 + i).values = [`ROW-${i}`, `Row ${i}`, undefined, 'Yes'];
    }
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          dryRunImport(s, tiny, { fileName: 'many.xlsx', bytes: await save(book) }),
        ),
      ),
    ).toMatchObject({ code: 'errors.excel.tooManyRows' });
    // A template with its dropdown rows and the example row is within the limits.
    const fresh = await as('hradmin', async (s) => createTemplate(s, tiny));
    expect(
      (
        await as('hradmin', async (s) =>
          dryRunImport(s, tiny, { fileName: 't.xlsx', bytes: fresh }),
        )
      ).errors.map((e) => e.code),
    ).toEqual(['excel.file.empty']);

    const wide = await load(await as('hradmin', async (s) => createTemplate(s, tiny)));
    wide.getWorksheet('Data')!.getCell('H1').value = 'Extra';
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          dryRunImport(s, tiny, { fileName: 'wide.xlsx', bytes: await save(wide) }),
        ),
      ),
    ).toMatchObject({ code: 'errors.excel.tooManyColumns' });
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          dryRunImport(s, tiny, { fileName: 'huge.xlsx', bytes: Buffer.alloc(300_000) }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
    expect(
      await errorOf(
        as('hradmin', async (s) =>
          dryRunImport(s, tiny, {
            fileName: 'junk.xlsx',
            bytes: Buffer.from('not a spreadsheet at all'),
          }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
  });

  it('streams a large export', async () => {
    const big = defineImportSpec({
      ...departmentImportSpec,
      key: 'test.departments_big',
      exportRows: async () =>
        Array.from({ length: 20_000 }, (_, i) => ({
          code: `D${i}`,
          name: `Department ${i}`,
          parentCode: undefined,
          active: true,
        })),
    });
    const result = await as('hradmin', async (s) => exportRecords(s, big));
    expect(result.rows).toBe(20_000);
    const sheet = (await load(result.bytes)).getWorksheet('Data')!;
    expect(sheet.rowCount).toBe(20_001);
    expect(sheet.getCell('A20001').value).toBe('D19999');
  });
});
