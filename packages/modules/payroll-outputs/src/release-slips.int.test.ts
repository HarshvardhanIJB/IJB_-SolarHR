import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { employments, payrollPayslips } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { getRun } from '@solarhr/module-payroll-run';
import {
  addDebitAccount,
  as,
  lockAugust,
  lockOctober,
  lockSeptember,
  pinClocks,
  runOutputsSweep,
  seedPayrollOutputsForTest,
  startStory,
  type Story,
} from './testing';
import { generateBankFiles, listLayouts, releaseBankFile } from './bank';
import { listPayments, recordPaymentStatus } from './payments';
import { openPayslip } from './payslips';
import { loadRegisterPeople } from './register';

/*
 * Held pay released in a regular run (release slip in regular run). August holds Dev's pay; the
 * September regular run releases it. Story A: Dev is still employed, so September pays Dev's own month
 * and the held August on the same row. Story B: Dev left on 31 August, so the release is a row of its
 * own. In both, once the run is paid, every rupee that reaches Dev's bank is on a slip: the sum of Dev's
 * slips for the run equals the register's net and the bank amount to the paisa, and the slip of the
 * held pay is for August and says so.
 *
 * The year to date of later slips (story A, then story C): a slip made after the release slip counts
 * August once; a slip made before it (October locked while September is not yet paid) leaves August
 * out, as nothing had been paid for August when it was made.
 */

const gate = await databaseTestGate();
const T = (n: bigint | string) => BigInt(n);

describe.skipIf(!gate.available)('release slips in a regular run (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let a: Story;
  let b: Story;
  let c: Story;
  const db = () => t.client.db;
  const sweep = () => runOutputsSweep(db(), { deps: { store: store.store } });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedPayrollOutputsForTest(t);
    a = await startStory(t, { prefix: 'RSA' });
    b = await startStory(t, { prefix: 'RSB' });
    c = await startStory(t, { prefix: 'RSC' });
    for (const st of [a, b, c]) {
      await addDebitAccount(st);
      await lockAugust(st);
    }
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
    expect(await sweep()).toMatchObject({ failed: 0 });
  }, 900_000);
  afterAll(async () => {
    pinClocks(null);
    await store?.cleanup();
    await t?.drop();
  });

  const slipsOf = (runId: string, personId: string) =>
    db()
      .select()
      .from(payrollPayslips)
      .where(and(eq(payrollPayslips.runId, runId), eq(payrollPayslips.personId, personId)));

  /** Makes the run's bank file, has it released and every payment come back paid: the run is paid. */
  const payRun = async (st: Story, runId: string) => {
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
    expect(await sweep()).toMatchObject({ failed: 0 });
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

  it('A: a person paid for September and released August gets both slips, August named on its own', async () => {
    const runId = a.runs.sep!;
    const dev = a.team.fx.persons.dev;
    // At lock: the slip of September only; the slip of the held pay waits for the payment.
    expect((await slipsOf(runId, dev)).map((r) => r.periodFrom)).toEqual(['2026-09-01']);
    await payRun(a, runId);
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
    expect(await slipsOf(runId, dev)).toHaveLength(0);
    await payRun(b, runId);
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

  /** The person's slip of the run's own period, opened. */
  const ownSlip = async (st: Story, runId: string, personId: string) => {
    const row = (await slipsOf(runId, personId)).find((r) => r.releasedFromRunId === null)!;
    return as(st, st.preparer, (s) => openPayslip(s, { slipId: row.id }));
  };
  const releaseSlip = async (st: Story, runId: string, personId: string) => {
    const row = (await slipsOf(runId, personId)).find((r) => r.releasedFromRunId !== null)!;
    return as(st, st.preparer, (s) => openPayslip(s, { slipId: row.id }));
  };
  const basicOf = (view: Awaited<ReturnType<typeof ownSlip>>) =>
    view.earnings.find((l) => l.key === 'earning.basic')!;

  it('A later: October, made after the release slip, counts August exactly once in its year to date', async () => {
    const dev = a.team.fx.persons.dev;
    const aug = await releaseSlip(a, a.runs.sep!, dev);
    const sep = await ownSlip(a, a.runs.sep!, dev);
    await lockOctober(a);
    expect(await sweep()).toMatchObject({ failed: 0 });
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
    await lockOctober(c);
    expect(await sweep()).toMatchObject({ failed: 0 });
    const sep = await ownSlip(c, c.runs.sep!, dev);
    const oct = await ownSlip(c, c.runs.oct!, dev);
    // When October was made, nothing had been paid for August: September and October only.
    expect(T(oct.totals.ytdNet)).toBe(T(sep.totals.net) + T(oct.totals.net));
    expect(T(oct.totals.ytdGross)).toBe(T(sep.totals.gross) + T(oct.totals.gross));
    // September is paid afterwards: the release slip is made then; October's slip keeps its figures.
    await payRun(c, c.runs.sep!);
    const aug = await releaseSlip(c, c.runs.sep!, dev);
    expect(aug.releasedFrom).toBe('2026-08-01');
    expect(T(aug.totals.ytdNet)).toBe(T(aug.totals.net));
    const octAfter = await ownSlip(c, c.runs.oct!, dev);
    expect(octAfter.totals).toEqual(oct.totals);
    await expectEveryRupeeOnASlip(c, c.runs.sep!);
  }, 300_000);
});
