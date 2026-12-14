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
 */

const gate = await databaseTestGate();
const T = (n: bigint | string) => BigInt(n);

describe.skipIf(!gate.available)('release slips in a regular run (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let a: Story;
  let b: Story;
  const db = () => t.client.db;
  const sweep = () => runOutputsSweep(db(), { deps: { store: store.store } });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedPayrollOutputsForTest(t);
    a = await startStory(t, { prefix: 'RSA' });
    b = await startStory(t, { prefix: 'RSB' });
    for (const st of [a, b]) {
      await addDebitAccount(st);
      await lockAugust(st);
    }
    await lockSeptember(a, { releaseHeld: true });
    await lockSeptember(b, {
      releaseHeld: true,
      // Dev leaves at the end of August (set directly: the exit workflow is not what is tested here).
      beforeRun: async () => {
        await db()
          .update(employments)
          .set({ endDate: '2026-08-31' })
          .where(eq(employments.personId, b.team.fx.persons.dev));
      },
    });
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
});
