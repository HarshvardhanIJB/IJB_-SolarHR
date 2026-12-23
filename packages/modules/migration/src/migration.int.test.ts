import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  importRuns,
  leaveLedgerEntries,
  leaveTypes,
  migrationBatches,
  payAssignments,
  people,
  users,
} from '@solarhr/db';
import { approveRequest, loadActor, withScope, type Actor } from '@solarhr/core';
import { REVIEWER_EMAIL } from '@solarhr/module-compensation/testing';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  decideItems,
  getBatch as getOrgBatch,
  setMapping,
  submitBatch as submitOrgBatch,
  uploadHierarchy,
  type ImportMapping,
} from '@solarhr/module-org';
import {
  checklist,
  discardBatch,
  getBatch,
  listBatches,
  reconciliation,
  submitBatch,
  uploadBatch,
} from './index';
import {
  buildInventedHierarchy,
  filledTemplate,
  inventedSeats,
  inventedStats,
  INVENTED_DEPARTMENTS,
  REVISION_DATE,
  START_DATE,
  seedMigrationForTest,
} from './testing';

/*
 * The whole checklist with an invented company of about 50 seats and 40 people in two legal
 * entities, generated in code: every import goes through a dry run, an approval by a second person and
 * the totals to compare with the file. Nobody in it is real.
 */

const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error as { code?: string; message?: string },
  );

describe.skipIf(!gate.available)('data migration checklist (database)', () => {
  let t: SeededTestDatabase;
  const seats = inventedSeats();
  const stats = inventedStats(seats);
  const filled = seats.filter((s) => s.name);
  const db = () => t.client.db;
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), await t.actor(key), work);
  const asActor = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const make = (key: string, specKey: string, rows: Record<string, string | number>[]) =>
    as(key, (s) => filledTemplate(s, specKey, rows));
  const uploadBytes = (key: string, specKey: string, bytes: Buffer, name = 'file.xlsx') =>
    as(key, (s) => uploadBatch(s, { specKey, fileName: name, bytes }));
  const upload = async (
    key: string,
    specKey: string,
    rows: Record<string, string | number>[],
    name = 'file.xlsx',
  ) => uploadBytes(key, specKey, await make(key, specKey, rows), name);
  const send = async (batchId: string, accept = false) =>
    as('hradmin', (s) => submitBatch(s, batchId, { acceptExceptions: accept }));
  const approve = (requestId: string) => as('admin', (s) => approveRequest(s, requestId));
  const stateOf = async (key: string) => {
    const list = await as('hradmin', (s) => checklist(s));
    return list.find((x) => x.key === key)!;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedMigrationForTest(t);
    // The company's own pay is what the checklist brings in: none of the starter data's.
    await t.client.pool.query('delete from pay_assignments');
  }, 600_000);
  afterAll(() => t?.drop());

  it('generates a company of 50 seats and 40 people', () => {
    expect(stats.seats).toBe(50);
    expect(stats.filled).toBe(40);
    expect(stats.vacant).toBe(10);
    expect(seats.map((s) => s.email).filter(Boolean)).toHaveLength(40);
    expect(new Set(seats.map((s) => s.email).filter(Boolean)).size).toBe(40);
  });

  it('refuses a step before the one it follows, and an empty checklist starts at nothing', async () => {
    const list = await as('hradmin', (s) => checklist(s));
    expect(list.map((x) => x.key)).toEqual([
      'organisation',
      'people',
      'identifiers',
      'leave',
      'pay',
    ]);
    expect(list.every((x) => x.state === 'not_started')).toBe(true);
    expect(list.map((x) => x.ready)).toEqual([true, false, false, false, false]);
    const early = await errorOf(
      upload('hradmin', 'people.employees', [
        { 'Work email': 'x@invented.example.test', Gender: 'undisclosed' },
      ]),
    );
    expect(early?.code).toBe('errors.migration.previousStep');
  });

  it('1 organisation: the hierarchy import brings the seats and people in on a second approval', async () => {
    const bytes = await buildInventedHierarchy(seats);
    const uploaded = await as('hradmin', (s) =>
      uploadHierarchy(s, { fileName: 'hierarchy.xlsx', bytes }),
    );
    const id = uploaded.batchId;
    const state = await as('hradmin', (s) => getOrgBatch(s, id));
    const mapping: ImportMapping = {
      ...state.mapping,
      entities: { alpha: t.id('entity:DHE'), beta: t.id('entity:DHP') },
      effectiveFrom: START_DATE,
    };
    await as('hradmin', (s) => setMapping(s, id, mapping));
    const after = await as('hradmin', (s) => getOrgBatch(s, id));
    const keys = after.plan.items
      .filter((i) => i.requiresDecision && i.status === 'open')
      .map((i) => i.key);
    await as('hradmin', (s) => decideItems(s, id, keys, 'accepted'));
    const { approvalRequestId } = await as('hradmin', (s) => submitOrgBatch(s, id));
    expect((await stateOf('organisation')).state).toBe('awaiting_approval');
    // The organisation's route is HR review: with the starter data a second HR reviewer exists and decides.
    const [reviewer] = await db()
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, REVIEWER_EMAIL));
    const reviewerActor = await loadActor(db(), { orgId: t.orgId, userId: reviewer!.id });
    await asActor(reviewerActor, (s) => approveRequest(s, approvalRequestId));
    expect((await stateOf('organisation')).state).toBe('committed');
    const rows = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(people)
      .where(sql`work_email like '%@invented.example.test'`);
    expect(rows[0]!.n).toBe(40);
  }, 300_000);

  it('2 people: a dry run with errors saves nothing; a clean file waits for a second person', async () => {
    const bad = await upload('hradmin', 'people.employees', [
      { 'Work email': 'nobody@invented.example.test', Gender: 'undisclosed' },
    ]);
    expect(bad.status).toBe('dry_run_errors');
    expect(bad.errors[0]!.message).toMatch(/No person with this work email/);
    expect(bad.annotated).not.toBeNull();
    const [held] = await db()
      .select()
      .from(migrationBatches)
      .where(eq(migrationBatches.id, bad.batchId));
    expect(held!.payloadEnc).toBeNull();

    const rows = filled.map((s, i) => ({
      'Work email': s.email!,
      'Date of birth': `19${70 + (i % 30)}-0${1 + (i % 9)}-1${i % 9}`,
      Gender: 'undisclosed',
    }));
    const peopleFile = await make('hradmin', 'people.employees', rows);
    const clean = await uploadBytes('hradmin', 'people.employees', peopleFile, 'people.xlsx');
    expect(clean.status, JSON.stringify(clean.errors.slice(0, 3))).toBe('dry_run_clean');
    expect(clean.rowCount).toBe(40);
    // While it waits, the rows are sealed: no mailbox in the clear, and nothing has been written yet.
    const [batch] = await db()
      .select()
      .from(migrationBatches)
      .where(eq(migrationBatches.id, clean.batchId));
    expect(batch!.payloadEnc).not.toBeNull();
    expect(batch!.payloadEnc).not.toContain('invented.example.test');
    expect(await stateOf('people')).toMatchObject({
      state: 'dry_run_clean',
      uploadedBy: expect.any(String),
    });
    // The same file again is the same batch.
    const again = await uploadBytes('hradmin', 'people.employees', peopleFile, 'people.xlsx');
    expect(again.alreadyUploaded).toBe(true);
    expect(again.batchId).toBe(clean.batchId);
    // Only the uploader sends it; an administrator who did not upload cannot.
    expect(await errorOf(as('admin', (s) => submitBatch(s, clean.batchId)))).toBeDefined();
    const { approvalRequestId } = await send(clean.batchId);
    expect((await stateOf('people')).state).toBe('awaiting_approval');
    // The uploader cannot approve their own file; nothing was written meanwhile.
    expect(await errorOf(as('hradmin', (s) => approveRequest(s, approvalRequestId)))).toBeDefined();
    expect((await stateOf('people')).state).toBe('awaiting_approval');
    await approve(approvalRequestId);
    const done = await stateOf('people');
    expect(done.state).toBe('committed');
    expect(done.approvedBy).toBeTruthy();
    // Sealed rows are blanked once committed.
    const [after] = await db()
      .select()
      .from(migrationBatches)
      .where(eq(migrationBatches.id, clean.batchId));
    expect(after!.payloadEnc).toBeNull();
    expect(after!.payloadPurgedAt).not.toBeNull();
    expect(
      await db().select().from(importRuns).where(eq(importRuns.specKey, 'people.employees')),
    ).toHaveLength(1);
    // A rerun of the committed file changes nothing.
    const rerun = await uploadBytes('hradmin', 'people.employees', peopleFile, 'people.xlsx');
    expect(rerun.alreadyUploaded).toBe(true);
    expect(
      await db()
        .select()
        .from(migrationBatches)
        .where(eq(migrationBatches.specKey, 'people.employees')),
    ).toHaveLength(2);
  }, 300_000);

  it('3 identifiers: a PAN for every person, each value still waiting for its own approval', async () => {
    const rows = filled.map((s, i) => ({
      'Work email': s.email!,
      PAN: `ZZZP${String.fromCharCode(65 + (i % 26))}${String(2000 + i)}K`,
    }));
    const batch = await upload('hradmin', 'people.statutory', rows, 'identifiers.xlsx');
    expect(batch.status, JSON.stringify(batch.errors.slice(0, 3))).toBe('dry_run_clean');
    const { approvalRequestId } = await send(batch.batchId);
    await approve(approvalRequestId);
    expect((await stateOf('identifiers')).state).toBe('committed');
    // No PAN is in a log or audit entry.
    const audits = await db()
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityType, 'migration.batch'));
    expect(
      JSON.stringify(audits, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toMatch(/ZZZP[A-Z]\d{4}K/);
  }, 300_000);

  it('4 leave: opening balances per person and type, refused where they contradict the ledger', async () => {
    // The company's leave types (the starter data has none without the demo set).
    await db()
      .insert(leaveTypes)
      .values([
        { orgId: t.orgId, code: 'EL', name: 'Earned leave', category: 'earned' },
        { orgId: t.orgId, code: 'CL', name: 'Casual leave', category: 'casual' },
      ])
      .onConflictDoNothing();
    const codes = ['EL', 'CL'];
    expect(codes.length).toBe(2);
    const rows = filled.flatMap((s, i) =>
      codes.map((code, k) => ({
        'Work email': s.email!,
        'Leave type code': code,
        'Balance as of': START_DATE,
        Days: 5 + ((i + k) % 7) + (k === 1 ? 0.5 : 0),
      })),
    );
    const batch = await upload('hradmin', 'leave.opening', rows, 'leave.xlsx');
    expect(batch.status, JSON.stringify(batch.errors.slice(0, 3))).toBe('dry_run_clean');
    expect(batch.rowCount).toBe(80);
    const { approvalRequestId } = await send(batch.batchId);
    await approve(approvalRequestId);
    expect((await stateOf('leave')).state).toBe('committed');
    const entries = await db()
      .select()
      .from(leaveLedgerEntries)
      .where(eq(leaveLedgerEntries.kind, 'opening'));
    expect(entries).toHaveLength(80);
    // A person and type cannot have a second opening, in another file either.
    const second = await upload('hradmin', 'leave.opening', [rows[0]!], 'leave-again.xlsx');
    expect(second.status).toBe('dry_run_errors');
    expect(second.errors[0]!.message).toMatch(/already has an opening balance/);
  }, 300_000);

  it('5 pay: history by date against the grade structure; one pay outside its band is an exception to accept', async () => {
    const rows = filled.flatMap((s) => [
      {
        'Work email': s.email!,
        'Effective from': START_DATE,
        'Annual pay (rupees)': s.annualRupees!,
        Reason: 'joining',
      },
      ...(s.revisedRupees
        ? [
            {
              'Work email': s.email!,
              'Effective from': REVISION_DATE,
              'Annual pay (rupees)': s.revisedRupees,
              Reason: 'revision',
            },
          ]
        : []),
    ]);
    // One person is paid above the top of the grade's band.
    const odd = rows.find((r) => r['Work email'] === filled[5]!.email && r.Reason === 'joining')!;
    odd['Annual pay (rupees)'] = bandTop(filled[5]!.grade) + 100_000;
    const batch = await upload('hradmin', 'compensation.pay_history', rows, 'pay.xlsx');
    expect(batch.status, JSON.stringify(batch.errors.slice(0, 3))).toBe('dry_run_clean');
    expect(batch.warnings.some((w) => w.code === 'compensation.pay.outsideBand')).toBe(true);
    // The exception must be accepted by the person who sends it.
    expect((await errorOf(send(batch.batchId)))?.code).toBe(
      'errors.migration.exceptionsNotAccepted',
    );
    const { approvalRequestId } = await send(batch.batchId, true);
    const view = await as('hradmin', (s) => getBatch(s, batch.batchId));
    expect(view).toMatchObject({
      status: 'awaiting_approval',
      exceptionCount: 1,
      exceptionsAccepted: true,
    });
    await approve(approvalRequestId);
    expect((await stateOf('pay')).state).toBe('committed');
    const rowsIn = await db()
      .select()
      .from(payAssignments)
      .where(eq(payAssignments.note, 'Imported from the earlier records'));
    expect(rowsIn.length).toBe(rows.length);
    expect(rowsIn.filter((r) => r.status === 'active')).toHaveLength(40);
    // The sealed amount is not readable in the row, and no amount is in any audit entry.
    expect(rowsIn.every((r) => r.annualPayEnc.startsWith('v1.'))).toBe(true);
    expect(JSON.stringify(rowsIn)).not.toContain(String(BigInt(filled[0]!.annualRupees!) * 100n));
  }, 300_000);

  it('totals match the files: headcount by department, leave days by type, monthly gross', async () => {
    const r = await as('hradmin', (s) => reconciliation(s));
    for (const dept of INVENTED_DEPARTMENTS) {
      const flat = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
      const row = r.headcountByDepartment.find((d) => flat(d.department) === flat(dept));
      expect(row, `${dept} in ${JSON.stringify(r.headcountByDepartment)}`).toBeDefined();
      expect(row!.count, dept).toBe(stats.byDept.get(dept));
      expect(row!.inFile, dept).toBe(stats.byDept.get(dept));
    }
    expect(r.withoutManager).toBeGreaterThanOrEqual(0);
    expect(r.leave.length).toBe(2);
    expect(r.leave.every((x) => x.matches === true)).toBe(true);
    expect(r.pay).not.toBeNull();
    expect(r.pay!.matches).toBe(true);
    // The pay total is the file's: the revised pay where there is one, a twelfth of a year.
    const odd = bandTop(filled[5]!.grade) + 100_000;
    const expected =
      stats.monthlyGrossPaise -
      (BigInt(filled[5]!.revisedRupees ?? filled[5]!.annualRupees!) * 100n) / 12n +
      (BigInt(filled[5]!.revisedRupees ?? odd) * 100n) / 12n;
    expect(BigInt(r.pay!.monthlyGrossPaise)).toBe(expected);
  });

  it('shows no pay total to someone without the pay permission', async () => {
    const hr = await t.actor('hradmin');
    const withoutPay = {
      ...hr,
      grants: hr.grants.filter((g) => !g.permission.startsWith('compensation.')),
    };
    const r = await asActor(withoutPay, (s) => reconciliation(s));
    expect(r.pay).toBeNull();
    expect(r.leave.length).toBe(2);
  });

  it('keeps the audit trail without a PAN or an amount, and shows who did each step', async () => {
    const batches = await as('hradmin', (s) => listBatches(s));
    expect(batches.filter((b) => b.status === 'committed')).toHaveLength(4);
    expect(batches.every((b) => b.uploadedBy !== null)).toBe(true);
    const text = JSON.stringify(
      await db()
        .select()
        .from(auditLog)
        .where(sql`action like 'migration.%' or action like 'compensation.pay.import'`),
      (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
    );
    expect(text).not.toMatch(/ZZZP[A-Z]\d{4}K/);
    expect(text).not.toContain(String(BigInt(filled[0]!.annualRupees!) * 100n));
  });

  it('is for people with the migration permission: every service refuses the others', async () => {
    const employee = await t.actor('employee');
    const manager = await t.actor('manager');
    const hrexec = await t.actor('hrexec');
    const id = '00000000-0000-4000-8000-000000000001';
    for (const actor of [employee, manager, hrexec]) {
      const calls: (() => Promise<unknown>)[] = [
        () => asActor(actor, (s) => checklist(s)),
        () => asActor(actor, (s) => reconciliation(s)),
        () => asActor(actor, (s) => listBatches(s)),
        () => asActor(actor, (s) => getBatch(s, id)),
        () =>
          asActor(actor, (s) =>
            uploadBatch(s, {
              specKey: 'leave.opening',
              fileName: 'x.xlsx',
              bytes: new Uint8Array(4),
            }),
          ),
        () => asActor(actor, (s) => submitBatch(s, id)),
        () => asActor(actor, (s) => discardBatch(s, id)),
      ];
      for (const call of calls) expect(await errorOf(call())).toBeDefined();
    }
    // Migration permission alone is not enough: the spec's own import permission is needed too.
    const hr = await t.actor('hradmin');
    const noLeave = {
      ...hr,
      grants: hr.grants.filter(
        (g) => g.permission !== 'leave.opening.import' && !g.permission.startsWith('leave.*'),
      ),
    };
    expect(
      await errorOf(
        asActor(noLeave, (s) =>
          uploadBatch(s, {
            specKey: 'leave.opening',
            fileName: 'x.xlsx',
            bytes: new Uint8Array(4),
          }),
        ),
      ),
    ).toBeDefined();
  });
});

function bandTop(grade: string): number {
  const m = /^L(\d+)$/.exec(grade);
  return (100_000 + (m ? 10 - Number(m[1]) : 11) * 50_000) * 4;
}
