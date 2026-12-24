import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { eq } from '@solarhr/db/orm';
import { leaveLedgerEntries, people } from '@solarhr/db';
import type { Actor } from '@solarhr/core';
import { createTemplate, dryRunImport, runImport } from '@solarhr/core/excel';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { openingBalanceImportSpec, runAccrual } from './index';
import { seedLeaveForTest } from './testing';
import { helpers, ist, pin } from './test-support';

/*
 * Opening leave balances (WP-64): one ledger entry of its own kind per person and leave type, never an
 * edit, refused where it would contradict what the ledger holds, and accrual skips the periods before it.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('opening leave balances (database)', () => {
  let t: SeededTestDatabase;
  let hr: Actor;
  let h: ReturnType<typeof helpers>;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
    h = helpers(t);
    hr = await t.actor('hradmin');
    pin(() => ist('2026-11-06', '10:00'));
  }, 240_000);
  afterAll(() => {
    pin(null);
    return t?.drop();
  });

  const emailOf = async (personId: string) =>
    (
      await t.client.db.select({ e: people.workEmail }).from(people).where(eq(people.id, personId))
    )[0]!.e!;

  async function file(rows: Record<string, string | number>[]): Promise<Buffer> {
    const bytes = await h.as(hr, (s) => createTemplate(s, openingBalanceImportSpec));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as never);
    const sheet = workbook.getWorksheet('Opening balances')!;
    const columns = new Map<string, number>();
    sheet.getRow(1).eachCell((cell, column) => columns.set(String(cell.value), column));
    rows.forEach((values, index) => {
      const row = sheet.getRow(2 + index);
      // Row 2 holds the template's example: every column is written, blank where the row gives nothing.
      for (const [header, column] of columns) row.getCell(column).value = values[header] ?? null;
      row.commit();
    });
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
  const row = (email: string, type: string, asOf: string, days: number) => ({
    'Work email': email,
    'Leave type code': type,
    'Balance as of': asOf,
    Days: days,
  });
  const ledger = (personId: string) =>
    t.client.db.select().from(leaveLedgerEntries).where(eq(leaveLedgerEntries.personId, personId));

  it('brings a balance in as an entry of its own kind, once, and a rerun changes nothing', async () => {
    const lakshmi = t.id('person:POS-0007');
    const bytes = await file([row(await emailOf(lakshmi), 'EL', '2026-03-31', 12.5)]);
    const dry = await h.as(hr, (s) =>
      dryRunImport(s, openingBalanceImportSpec, { fileName: 'opening.xlsx', bytes }),
    );
    expect(dry.errors, JSON.stringify(dry.errors)).toEqual([]);
    const done = await runImport(t.client.db, hr, openingBalanceImportSpec, {
      fileName: 'opening.xlsx',
      bytes,
    });
    expect(done.status).toBe('committed');
    const entries = (await ledger(lakshmi)).filter((e) => e.kind === 'opening');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      milliDays: 12_500,
      sourceType: 'opening',
      effectiveOn: '2026-03-31',
    });
    const again = await runImport(t.client.db, hr, openingBalanceImportSpec, {
      fileName: 'opening.xlsx',
      bytes,
    });
    expect(again.status).toBe('already_imported');
    expect((await ledger(lakshmi)).filter((e) => e.kind === 'opening')).toHaveLength(1);
  });

  it('refuses a second opening for the same person and type, even in another file', async () => {
    const lakshmi = t.id('person:POS-0007');
    const bytes = await file([row(await emailOf(lakshmi), 'EL', '2026-03-31', 3)]);
    const dry = await h.as(hr, (s) =>
      dryRunImport(s, openingBalanceImportSpec, { fileName: 'second.xlsx', bytes }),
    );
    expect(dry.ok).toBe(false);
    expect(dry.errors.map((e) => e.message).join(' ')).toMatch(/already has an opening balance/);
  });

  it('starts accrual the day after the opening date, never backfills across it, and carries on across a year end', async () => {
    const lakshmi = t.id('person:POS-0007');
    const el = await h.typeId('EL');
    // Accrual runs over a window that reaches back before the opening date, up to February of the next year.
    await h.as(hr, (s) =>
      runAccrual(s, { from: '2026-01-01', to: '2027-02-10' }, { now: ist('2027-02-10', '10:00') }),
    );
    const credits = (await ledger(lakshmi)).filter(
      (e) => e.leaveTypeId === el && e.sourceType === 'accrual',
    );
    expect(credits.length).toBeGreaterThan(0);
    // Nothing on or before the opening date: the periods of January to March are inside the opening.
    expect(credits.every((e) => e.effectiveOn > '2026-03-31')).toBe(true);
    // The first credit is the period that starts the day after, and the year end does not stop it.
    expect(credits.map((e) => e.effectiveOn).sort()[0]).toBe('2026-04-01');
    expect(credits.some((e) => e.effectiveOn >= '2027-01-01')).toBe(true);
    // The balance is the opening plus every credit since: nothing counted twice, nothing lost.
    const sum = (await ledger(lakshmi))
      .filter((e) => e.leaveTypeId === el)
      .reduce((total, e) => total + e.milliDays, 0);
    expect(sum).toBe(12_500 + credits.reduce((total, e) => total + e.milliDays, 0));
    // Running it again adds nothing.
    await h.as(hr, (s) =>
      runAccrual(s, { from: '2026-01-01', to: '2027-02-10' }, { now: ist('2027-02-10', '10:00') }),
    );
    expect(
      (await ledger(lakshmi)).filter((e) => e.sourceType === 'accrual' && e.leaveTypeId === el),
    ).toHaveLength(credits.length);
  });

  it('refuses an opening where the ledger already holds entries on or after its date', async () => {
    const sameer = t.id('person:POS-0005');
    expect((await ledger(sameer)).some((e) => e.sourceType === 'accrual')).toBe(true);
    const bytes = await file([row(await emailOf(sameer), 'EL', '2026-03-31', 5)]);
    const dry = await h.as(hr, (s) =>
      dryRunImport(s, openingBalanceImportSpec, { fileName: 'late.xlsx', bytes }),
    );
    expect(dry.ok).toBe(false);
    expect(dry.errors.map((e) => e.message).join(' ')).toMatch(/entries (after|before) this date/);
    // And nothing was written.
    expect((await ledger(sameer)).filter((e) => e.kind === 'opening')).toHaveLength(0);
  });

  it('refuses a future date, a zero balance, an unknown person and an unknown type', async () => {
    const lakshmi = t.id('person:POS-0007');
    const email = await emailOf(lakshmi);
    const bytes = await file([
      row(email, 'CL', '2031-01-01', 2),
      row(email, 'SL', '2026-03-31', 0),
      row(email, 'SL', '2026-03-31', 0.0004),
      { ...row(email, 'EL', '2026-03-31', 2), 'Employee code': 'NO-SUCH-CODE' },
      row('nobody@invented.example.test', 'SL', '2026-03-31', 2),
      row(email, 'ZZ', '2026-03-31', 2),
    ]);
    const dry = await h.as(hr, (s) =>
      dryRunImport(s, openingBalanceImportSpec, { fileName: 'bad.xlsx', bytes }),
    );
    expect(dry.ok).toBe(false);
    const text = dry.errors.map((e) => e.message).join(' | ');
    expect(text).toMatch(/future/);
    expect(text).toMatch(/Days must be at least 0.001/);
    expect(text).toMatch(/No person with this work email/);
    // A code that matches no one is an error even when the e-mail alone would have found the person.
    expect(text).toMatch(/No person with this employee code/);
    expect(dry.errors.length).toBeGreaterThanOrEqual(6);
  });

  it('is for people who hold the opening-balance permission', async () => {
    const employee = await t.actor('employee');
    await expect(
      h.as(employee, (s) => createTemplate(s, openingBalanceImportSpec)),
    ).rejects.toThrow();
  });
});
