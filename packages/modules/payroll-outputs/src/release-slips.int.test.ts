import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, isNotNull, sql } from '@solarhr/db/orm';
import {
  auditLog,
  documents,
  employments,
  notifications,
  payrollOutputs,
  payrollPayslips,
  payrollRegisterRows,
} from '@solarhr/db';
import type { Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { getRun } from '@solarhr/module-payroll-run';
import {
  addBank,
  addDebitAccount,
  addEmployeeLogin,
  as,
  lockAugust,
  lockOctober,
  lockSeptember,
  lockSupplementary,
  pinClocks,
  runOutputsSweep,
  seedPayrollOutputsForTest,
  startStory,
  type Story,
} from './testing';
import { generateBankFiles, listLayouts, releaseBankFile } from './bank';
import { listPayments, recordPaymentStatus } from './payments';
import { listRunPayslips, myPayslips, openPayslip } from './payslips';
import { outputsStatus } from './outputs';
import { loadRegisterPeople } from './register';

/*
 * Held pay released in a regular run (release slip in regular run). August holds Dev's pay; the
 * September regular run releases it.
 *  - A: Dev is still employed, so September pays Dev's own month and the held August on one row.
 *  - B: Dev left on 31 August, so the release is a row of its own.
 *  - C: October is locked before September is paid (the year to date of a slip made before the
 *    release slip).
 *  - D: two people held; the held register row of one is missing when September is paid.
 *  - F: a supplementary run for August where Dev's one-off row also carries the release.
 * Once a run is paid, every rupee that reaches a person's bank is on a slip: the sum of their slips
 * for the run equals the register's net and the bank amount to the paisa, and the slip of the held
 * pay is for the held month and says so. Each test sets up the state it needs (`paid` pays a run
 * once), so any one of them can run on its own.
 */

const gate = await databaseTestGate();
const T = (n: bigint | string) => BigInt(n);

describe.skipIf(!gate.available)('release slips in a regular run (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let a: Story;
  let b: Story;
  let c: Story;
  let d: Story;
  let f: Story;
  const logins: { a?: Actor; b?: Actor } = {};
  const renderer = createChromiumPdfRenderer();
  const db = () => t.client.db;
  const sweep = () => runOutputsSweep(db(), { deps: { store: store.store } });
  /**
   * The worker's passes with the renderer until no slip is queued: slips become PDFs and their people
   * are told. One pass renders at most 50 slips, oldest first, and these stories queue more than that.
   */
  const renderAll = async () => {
    for (let pass = 0; pass < 10; pass += 1) {
      const done = await runOutputsSweep(db(), { deps: { store: store.store, renderer } });
      expect(done.failed).toBe(0);
      const queued = await db()
        .select({ id: payrollPayslips.id })
        .from(payrollPayslips)
        .where(eq(payrollPayslips.status, 'queued'));
      if (queued.length === 0) return;
    }
    throw new Error('Slips are still queued after ten render passes');
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedPayrollOutputsForTest(t);
    a = await startStory(t, { prefix: 'RSA' });
    b = await startStory(t, { prefix: 'RSB' });
    c = await startStory(t, { prefix: 'RSC' });
    d = await startStory(t, { prefix: 'RSD' });
    f = await startStory(t, { prefix: 'RSF' });
    // Dev signs in with a login of their own in A and B (their slips carry it from when they are made).
    logins.a = await addEmployeeLogin(t, {
      name: a.team.fx.names.dev,
      personId: a.team.fx.persons.dev,
    });
    logins.b = await addEmployeeLogin(t, {
      name: b.team.fx.names.dev,
      personId: b.team.fx.persons.dev,
    });
    for (const st of [a, b, c, f]) {
      await addDebitAccount(st);
      await lockAugust(st);
    }
    await addDebitAccount(d);
    await lockAugust(d, { alsoHold: ['chetan'] });
    await lockSeptember(a, { releaseHeld: true });
    await lockSeptember(b, {
      releaseHeld: true,
      // Dev leaves at the end of August. Set directly in the database: the exit workflow is not what
      // is tested here (offboarding's exit-case rule is a service check, `errors.people.exitFromCase`,
      // and no exit case exists for Dev; payroll picks members by employment dates only).
      beforeRun: async () => {
        await db()
          .update(employments)
          .set({ endDate: '2026-08-31' })
          .where(eq(employments.personId, b.team.fx.persons.dev));
      },
    });
    await lockSeptember(c, { releaseHeld: true });
    await lockSeptember(d, { releaseHeld: true });
    // F's Dev is paid in the supplementary run (a one-off award), so needs a bank account, which
    // September gives Dev in the other stories.
    await addBank(
      f,
      'dev',
      7,
      [...f.prefix].reduce((n, ch) => n + ch.charCodeAt(0), 0),
    );
    await lockSupplementary(f, { releaseOnOneOff: true });
    expect(await sweep()).toMatchObject({ failed: 0 });
  }, 1_500_000);
  afterAll(async () => {
    pinClocks(null);
    await renderer.close();
    await store?.cleanup();
    await t?.drop();
  });

  const slipsOf = (runId: string, personId: string) =>
    db()
      .select()
      .from(payrollPayslips)
      .where(and(eq(payrollPayslips.runId, runId), eq(payrollPayslips.personId, personId)));

  const outputsOf = async (runId: string) =>
    (await db().select().from(payrollOutputs).where(eq(payrollOutputs.runId, runId)))[0]!;

  /** Makes the run's bank file, has it released and every payment come back paid, once: the run is paid. */
  const paid = async (st: Story, runId: string) => {
    if ((await as(st, st.verifier, (s) => getRun(s, { runId }))).status === 'paid') return;
    const layouts = await as(st, st.preparer, (s) => listLayouts(s));
    const made = await as(st, st.preparer, (s) =>
      generateBankFiles(
        s,
        {
          runId,
          layoutId: layouts.find((l) => l.key === 'demo_delimited')!.id,
          debitAccountId: st.debitAccountId!,
          valueDate: '2026-09-28',
        },
        { store: store.store },
      ),
    );
    if (!made.ok) throw new Error(JSON.stringify(made));
    for (const file of made.files)
      await as(st, st.releaser, (s) => releaseBankFile(s, { fileId: file.id }));
    for (const p of await as(st, st.verifier, (s) => listPayments(s, { runId })))
      await as(st, st.verifier, (s) =>
        recordPaymentStatus(
          s,
          { paymentId: p.id, status: 'paid', date: '2026-09-28' },
          { now: st.clock },
        ),
      );
    expect((await as(st, st.verifier, (s) => getRun(s, { runId }))).status).toBe('paid');
  };

  /** For everyone the run pays: their slips for the run add up to the register's net and the bank's. */
  const expectEveryRupeeOnASlip = async (st: Story, runId: string) => {
    const register = await as(st, st.preparer, (s) => loadRegisterPeople(s, runId));
    const payments = await as(st, st.verifier, (s) => listPayments(s, { runId }));
    const payable = register.filter((p) => p.state === 'included' && p.payNet > 0n);
    expect(payable.length).toBeGreaterThan(0);
    for (const person of payable) {
      let onSlips = 0n;
      for (const row of await slipsOf(runId, person.personId)) {
        const view = await as(st, st.preparer, (s) => openPayslip(s, { slipId: row.id }));
        onSlips += T(view.totals.net);
      }
      const banked = payments.filter((p) => p.personId === person.personId && p.latest);
      expect(banked).toHaveLength(1);
      expect({ name: person.name, onSlips }).toEqual({ name: person.name, onSlips: person.payNet });
      expect(T(banked[0]!.amount!)).toBe(person.payNet);
    }
  };

  /** The person's slip of the run's own period, or of the held pay it released, opened by payroll. */
  const ownSlip = async (st: Story, runId: string, personId: string) => {
    const row = (await slipsOf(runId, personId)).find((r) => r.releasedFromRunId === null)!;
    return as(st, st.preparer, (s) => openPayslip(s, { slipId: row.id }));
  };
  const releaseSlip = async (st: Story, runId: string, personId: string) => {
    const row = (await slipsOf(runId, personId)).find((r) => r.releasedFromRunId !== null)!;
    return as(st, st.preparer, (s) => openPayslip(s, { slipId: row.id }));
  };
  /** Takes a run's release slips away and asks for them again, as if it had only just been paid. */
  const askReleaseSlipsAgain = (runId: string) =>
    db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx
        .delete(payrollPayslips)
        .where(and(eq(payrollPayslips.runId, runId), isNotNull(payrollPayslips.releasedFromRunId)));
      await tx
        .update(payrollOutputs)
        .set({ slipsPending: true })
        .where(eq(payrollOutputs.runId, runId));
    });
  const basicOf = (view: Awaited<ReturnType<typeof ownSlip>>) =>
    view.earnings.find((l) => l.key === 'earning.basic')!;

  it('A: a person paid for September and released August gets both slips, August named on its own', async () => {
    const runId = a.runs.sep!;
    const dev = a.team.fx.persons.dev;
    // At lock: the slip of September only; the slip of the held pay waits for the payment.
    if ((await as(a, a.verifier, (s) => getRun(s, { runId }))).status !== 'paid')
      expect((await slipsOf(runId, dev)).map((r) => r.periodFrom)).toEqual(['2026-09-01']);
    await paid(a, runId);
    await sweep();
    const slips = await slipsOf(runId, dev);
    expect(slips).toHaveLength(2);
    const own = slips.find((r) => r.releasedFromRunId === null)!;
    const release = slips.find((r) => r.releasedFromRunId === a.runs.aug)!;
    expect(own).toMatchObject({ periodFrom: '2026-09-01' });
    expect(release).toMatchObject({ periodFrom: '2026-08-01', kind: 'supplementary' });
    const ownView = await as(a, a.preparer, (s) => openPayslip(s, { slipId: own.id }));
    const releaseView = await as(a, a.preparer, (s) => openPayslip(s, { slipId: release.id }));
    expect(ownView.releasedFrom).toBeNull();
    expect(releaseView.releasedFrom).toBe('2026-08-01');
    // The release slip carries August's own lines and net, and no tax summary of September's.
    const august = (await as(a, a.preparer, (s) => loadRegisterPeople(s, a.runs.aug!))).find(
      (p) => p.personId === dev,
    )!;
    expect(august.state).toBe('held');
    expect(T(releaseView.totals.net)).toBe(august.totals.net);
    expect(T(releaseView.totals.gross)).toBe(august.totals.gross);
    expect(releaseView.tax).toBeNull();
    const september = (await as(a, a.preparer, (s) => loadRegisterPeople(s, runId))).find(
      (p) => p.personId === dev,
    )!;
    expect(september.mode).toBe('full');
    expect(T(ownView.totals.net)).toBe(september.ownNet);
    expect(T(releaseView.totals.net)).toBe(september.releasedNet);
    await expectEveryRupeeOnASlip(a, runId);
    // The run's list shows both, the release slip marked with its month, after the own slip.
    const list = (await as(a, a.preparer, (s) => listRunPayslips(s, { runId }))).filter(
      (r) => r.personId === dev,
    );
    expect(list.map((r) => [r.periodFrom, r.heldPay])).toEqual([
      ['2026-09-01', false],
      ['2026-08-01', true],
    ]);
    // Sweeping again makes nothing twice.
    await sweep();
    expect(await slipsOf(runId, dev)).toHaveLength(2);
  }, 300_000);

  it('B: a person who left, paid only the released August in the regular run, gets the release slip', async () => {
    const runId = b.runs.sep!;
    const dev = b.team.fx.persons.dev;
    const september = (await as(b, b.preparer, (s) => loadRegisterPeople(s, runId))).find(
      (p) => p.personId === dev,
    )!;
    expect(september.mode).toBe('release');
    await paid(b, runId);
    await sweep();
    const slips = await slipsOf(runId, dev);
    expect(slips).toHaveLength(1);
    expect(slips[0]).toMatchObject({
      periodFrom: '2026-08-01',
      kind: 'supplementary',
      releasedFromRunId: b.runs.aug,
    });
    const view = await as(b, b.preparer, (s) => openPayslip(s, { slipId: slips[0]!.id }));
    expect(view.releasedFrom).toBe('2026-08-01');
    expect(T(view.totals.net)).toBe(september.releasedNet);
    await expectEveryRupeeOnASlip(b, runId);
  }, 300_000);

  it('A and B: the slips become two documents; each person opens their own and is told, August named', async () => {
    await paid(a, a.runs.sep!);
    await paid(b, b.runs.sep!);
    await sweep();
    await renderAll();
    // A: two slips for Dev in September's run, two documents with titles that differ.
    const rows = await slipsOf(a.runs.sep!, a.team.fx.persons.dev);
    expect(rows.map((r) => r.status)).toEqual(['ready', 'ready']);
    const docIds = rows.map((r) => r.documentId!);
    expect(new Set(docIds).size).toBe(2);
    const titles = await db()
      .select({ id: documents.id, title: documents.title })
      .from(documents)
      .where(inArray(documents.id, docIds));
    expect(titles.map((x) => x.title).sort()).toEqual([
      'Payslip August 2026 (held pay released)',
      'Payslip September 2026',
    ]);
    for (const [st, login, expected] of [
      [a, logins.a!, ['2026-08-01', '2026-09-01']],
      [b, logins.b!, ['2026-08-01']],
    ] as const) {
      // The person's own list and their own sign-in open the release slip.
      const mine = await as(st, login, (s) => myPayslips(s));
      expect(mine.map((m) => m.month).sort()).toEqual([...expected]);
      const held = mine.find((m) => m.month === '2026-08-01')!;
      const view = await as(st, login, (s) => openPayslip(s, { slipId: held.id }));
      expect(view.releasedFrom).toBe('2026-08-01');
      // The notice goes to their login and names the held month.
      const notices = await db()
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, login.userId!),
            eq(notifications.eventKey, 'payroll.payslip.ready'),
          ),
        );
      expect(notices.some((n) => n.body.includes('August 2026'))).toBe(true);
      expect(notices).toHaveLength(expected.length);
    }
  }, 600_000);

  it('A later: October, made after the release slip, counts August exactly once in its year to date', async () => {
    const dev = a.team.fx.persons.dev;
    await paid(a, a.runs.sep!);
    await sweep();
    if (!a.runs.oct) await lockOctober(a);
    await sweep();
    const aug = await releaseSlip(a, a.runs.sep!, dev);
    const sep = await ownSlip(a, a.runs.sep!, dev);
    const oct = await ownSlip(a, a.runs.oct!, dev);
    expect(oct.period.from).toBe('2026-10-01');
    // Three months paid on slips so far: August (on its release slip), September and October.
    const months = [aug, sep, oct];
    const total = (key: 'gross' | 'deductions' | 'net') =>
      months.reduce((n, v) => n + T(v.totals[key]), 0n);
    expect(T(oct.totals.ytdGross)).toBe(total('gross'));
    expect(T(oct.totals.ytdDeductions)).toBe(total('deductions'));
    expect(T(oct.totals.ytdNet)).toBe(total('net'));
    // August once, not twice: what is left after September and October is August's net exactly.
    expect(T(oct.totals.ytdNet) - T(sep.totals.net) - T(oct.totals.net)).toBe(T(aug.totals.net));
    expect(T(basicOf(oct).ytd)).toBe(months.reduce((n, v) => n + T(basicOf(v).amount), 0n));
    // The release slip's own year to date is August alone (nothing was paid to Dev before it), and
    // September's slip, made at its lock before August was paid, does not count August.
    expect(T(aug.totals.ytdNet)).toBe(T(aug.totals.net));
    expect(T(sep.totals.ytdNet)).toBe(T(sep.totals.net));
  }, 300_000);

  it('C: October locked before September is paid leaves August out of its year to date, as of then', async () => {
    const dev = c.team.fx.persons.dev;
    expect((await as(c, c.verifier, (s) => getRun(s, { runId: c.runs.sep! }))).status).toBe(
      'locked',
    );
    await lockOctober(c);
    await sweep();
    const sep = await ownSlip(c, c.runs.sep!, dev);
    const oct = await ownSlip(c, c.runs.oct!, dev);
    // When October was made, nothing had been paid for August: September and October only.
    expect(T(oct.totals.ytdNet)).toBe(T(sep.totals.net) + T(oct.totals.net));
    expect(T(oct.totals.ytdGross)).toBe(T(sep.totals.gross) + T(oct.totals.gross));
    // September is paid afterwards: the release slip is made then; October's slip keeps its figures.
    await paid(c, c.runs.sep!);
    await sweep();
    const aug = await releaseSlip(c, c.runs.sep!, dev);
    expect(aug.releasedFrom).toBe('2026-08-01');
    expect(T(aug.totals.ytdNet)).toBe(T(aug.totals.net));
    const octAfter = await ownSlip(c, c.runs.oct!, dev);
    expect(octAfter.totals).toEqual(oct.totals);
    await expectEveryRupeeOnASlip(c, c.runs.sep!);
  }, 300_000);

  it("D: a missing held register row keeps the run asking and shows why; the others' slips are made", async () => {
    const runId = d.runs.sep!;
    const dev = d.team.fx.persons.dev;
    const chetan = d.team.fx.persons.chetan;
    // Dev's August register row is not there (as if the held run's outputs had failed for Dev).
    const where = and(
      eq(payrollRegisterRows.runId, d.runs.aug!),
      eq(payrollRegisterRows.personId, dev),
    );
    const [kept] = await db().select().from(payrollRegisterRows).where(where);
    expect(kept).toBeDefined();
    await db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.delete(payrollRegisterRows).where(where);
    });
    await paid(d, runId);
    const first = await sweep();
    expect(first.failed).toBeGreaterThanOrEqual(1);
    // Chetan's release slip is made and kept; Dev's is not, and the run keeps asking.
    expect((await slipsOf(runId, chetan)).map((r) => r.releasedFromRunId)).toEqual(
      expect.arrayContaining([null, d.runs.aug]),
    );
    expect((await slipsOf(runId, dev)).map((r) => r.releasedFromRunId)).toEqual([null]);
    expect(await outputsOf(runId)).toMatchObject({
      status: 'ready',
      slipsPending: true,
      errorCode: 'RELEASE_SLIP_WAITING',
    });
    // What the run's pages read, for payroll staff (`WhenOutputsReady` shows the warning).
    expect(await as(d, d.preparer, (s) => outputsStatus(s, { runId }))).toEqual({
      status: 'ready',
      errorCode: 'RELEASE_SLIP_WAITING',
    });
    // Another pass while the row is still missing makes nothing twice and keeps asking.
    await sweep();
    expect(await slipsOf(runId, chetan)).toHaveLength(2);
    expect((await outputsOf(runId)).slipsPending).toBe(true);
    // The row is back: the next pass makes Dev's release slip and the run stops asking.
    await db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.insert(payrollRegisterRows).values(kept!);
    });
    const second = await sweep();
    expect(second.failed).toBe(0);
    expect((await slipsOf(runId, dev)).map((r) => r.releasedFromRunId).sort()).toEqual(
      [d.runs.aug, null].sort(),
    );
    expect(await outputsOf(runId)).toMatchObject({ slipsPending: false, errorCode: null });
    await expectEveryRupeeOnASlip(d, runId);
  }, 300_000);

  it('D again: two people released from one held run, and that run is read once', async () => {
    const runId = d.runs.sep!;
    await paid(d, runId);
    await sweep();
    await askReleaseSlipsAgain(runId);
    // Every read of a locked run's people leaves one audit entry on the run.
    const reads = async () =>
      (
        await db()
          .select({ id: auditLog.id })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.action, 'payroll.result.read_locked'),
              eq(auditLog.entityId, d.runs.aug!),
            ),
          )
      ).length;
    const before = await reads();
    expect((await sweep()).failed).toBe(0);
    expect((await reads()) - before).toBe(1);
    for (const key of ['dev', 'chetan'] as const) {
      const slip = await releaseSlip(d, runId, d.team.fx.persons[key]);
      expect(slip.period).toEqual({ from: '2026-08-01', to: '2026-08-31' });
    }
  }, 300_000);

  it("D later: a person who changed job since still gets the held month's job on the release slip", async () => {
    const runId = d.runs.sep!;
    const dev = d.team.fx.persons.dev;
    await paid(d, runId);
    await sweep();
    // September's own slip was made while Dev still had August's job.
    const { title, department, grade, location } = (await ownSlip(d, runId, dev)).employee;
    // From 1 September the same seat has another title, department and grade.
    await db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      const ended = await tx.execute<{ id: string }>(sql`
        update position_versions set effective_to = '2026-08-31'
         where effective_to is null
           and position_id = (select position_id from employments where person_id = ${dev}::uuid)
        returning id`);
      expect(ended.rows).toHaveLength(1);
      await tx.execute(sql`
        insert into position_versions (org_id, position_id, effective_from, status, title,
               department_id, grade_id, legal_entity_id, location_id, reports_to_position_id)
        select v.org_id, v.position_id, '2026-09-01', v.status, 'Night Shift Planner',
               (select x.id from departments x
                 where x.org_id = v.org_id and x.id <> v.department_id order by x.code limit 1),
               (select x.id from grades x
                 where x.org_id = v.org_id and x.id <> v.grade_id order by x.code limit 1),
               v.legal_entity_id, v.location_id, v.reports_to_position_id
          from position_versions v where v.id = ${ended.rows[0]!.id}::uuid`);
    });
    await askReleaseSlipsAgain(runId);
    expect((await sweep()).failed).toBe(0);
    const view = await releaseSlip(d, runId, dev);
    expect(title).not.toBeNull();
    expect(view.employee).toMatchObject({ title, department, grade, location });
  }, 300_000);

  it("F: a supplementary run's one-off row that carries a release gives the release slip too", async () => {
    const runId = f.runs.supp!;
    const dev = f.team.fx.persons.dev;
    const row = (await as(f, f.preparer, (s) => loadRegisterPeople(s, runId))).find(
      (p) => p.personId === dev,
    )!;
    expect(row.mode).toBe('one_off');
    expect(row.releasedNet).toBeGreaterThan(0n);
    await paid(f, runId);
    await sweep();
    const slips = await slipsOf(runId, dev);
    expect(slips.map((r) => r.releasedFromRunId).sort()).toEqual([f.runs.aug, null].sort());
    // Both are for August (the supplementary run's month is the held month): only the release one
    // says it releases held pay.
    expect(slips.map((r) => r.periodFrom)).toEqual(['2026-08-01', '2026-08-01']);
    expect((await releaseSlip(f, runId, dev)).releasedFrom).toBe('2026-08-01');
    expect((await ownSlip(f, runId, dev)).releasedFrom).toBeNull();
    await expectEveryRupeeOnASlip(f, runId);
  }, 300_000);

  it('B again: a release slip from before the new column (no held run on it) is not made twice', async () => {
    const runId = b.runs.sep!;
    const dev = b.team.fx.persons.dev;
    await paid(b, runId);
    await sweep();
    // As made before migration 0033: the release-only row's slip has no held run recorded.
    await db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx
        .update(payrollPayslips)
        .set({ releasedFromRunId: null })
        .where(and(eq(payrollPayslips.runId, runId), eq(payrollPayslips.personId, dev)));
      await tx
        .update(payrollOutputs)
        .set({ slipsPending: true })
        .where(eq(payrollOutputs.runId, runId));
    });
    await sweep();
    const slips = await slipsOf(runId, dev);
    expect(slips).toHaveLength(1);
    expect(slips[0]!.releasedFromRunId).toBeNull();
    expect((await outputsOf(runId)).slipsPending).toBe(false);
  }, 300_000);
});
