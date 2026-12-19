import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import { payrollBankFiles, payrollPayments, payrollRuns } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { createRun } from '@solarhr/module-payroll-run';
import {
  addDebitAccount,
  as,
  lockAugust,
  lockSeptember,
  lockSupplementary,
  pinClocks,
  runOutputsSweep,
  seedPayrollOutputsForTest,
  startStory,
  type Story,
} from './testing';
import {
  generateBankFiles,
  isReferenceTaken,
  listBankFiles,
  listLayouts,
  releaseBankFile,
  type BankFileView,
} from './bank';
import { recordPaymentStatus } from './payments';
import { getRegister, loadRegisterPeople } from './register';

/*
 * Payment references across pay groups (bank references per run). One organisation, two legal entities
 * each with its own pay group (stories A and B), both paying August and September, plus a
 * supplementary August run in each. The references share one unique key per organisation, so every
 * run of a kind and month needs its own ordinal: the files are made in both orders, two runs opened in
 * the same instant still differ, a run's ordinal stays put once it has made a file, and a reference
 * that is taken after all is refused in words.
 */

const gate = await databaseTestGate();
const T = (n: bigint | string) => BigInt(n);

describe.skipIf(!gate.available)('bank file references across pay groups (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let a: Story;
  let b: Story;
  let layoutId: string;
  const db = () => t.client.db;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedPayrollOutputsForTest(t);
    a = await startStory(t, { prefix: 'BRA' });
    b = await startStory(t, { prefix: 'BRB' });
    await addDebitAccount(a);
    await addDebitAccount(b);
    // A's runs are opened before B's in each month.
    await lockAugust(a);
    await lockAugust(b);
    await lockSeptember(a);
    await lockSeptember(b);
    await lockSupplementary(a);
    await lockSupplementary(b);
    // The worker makes each run's register (no renderer needed: no payslip PDFs here).
    const swept = await runOutputsSweep(db(), { deps: { store: store.store } });
    expect(swept).toMatchObject({ generated: 6, failed: 0 });
    layoutId = (await as(a, a.preparer, (s) => listLayouts(s))).find(
      (l) => l.key === 'demo_delimited',
    )!.id;
  }, 900_000);
  afterAll(async () => {
    pinClocks(null);
    await store?.cleanup();
    await t?.drop();
  });

  const make = (
    st: Story,
    runId: string,
    valueDate: string,
    personIds?: readonly string[],
  ): Promise<BankFileView[]> =>
    as(st, st.preparer, (s) =>
      generateBankFiles(
        s,
        { runId, layoutId, debitAccountId: st.debitAccountId!, valueDate, personIds },
        { store: store.store },
      ),
    ).then((result) => {
      if (!result.ok) throw new Error(`no file: ${result.reason}`);
      return result.files;
    });

  const referencesOf = async (runId: string) =>
    (
      await db()
        .select({ reference: payrollPayments.reference })
        .from(payrollPayments)
        .where(eq(payrollPayments.runId, runId))
        .orderBy(asc(payrollPayments.reference))
    ).map((r) => r.reference);

  /** Every file of the run together pays everyone payable and not held, to the paisa. */
  const expectComplete = async (st: Story, runId: string, files: BankFileView[]) => {
    const register = await as(st, st.preparer, (s) => getRegister(s, { runId }));
    const payable = (await as(st, st.preparer, (s) => loadRegisterPeople(s, runId))).filter(
      (p) => p.state === 'included' && p.payNet > 0n,
    );
    expect(payable.length).toBeGreaterThan(0);
    expect(files.reduce((n, f) => n + f.people, 0)).toBe(payable.length);
    expect(files.reduce((sum, f) => sum + T(f.total!), 0n)).toBe(T(register.totals.payNet));
    expect(files.reduce((sum, f) => sum + T(f.total!), 0n)).toBe(
      payable.reduce((sum, p) => sum + p.payNet, 0n),
    );
    expect(await referencesOf(runId)).toHaveLength(payable.length);
  };

  const expectAllDistinct = async () => {
    const rows = await db()
      .select({ reference: payrollPayments.reference })
      .from(payrollPayments)
      .where(eq(payrollPayments.orgId, t.orgId));
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.reference)).size).toBe(rows.length);
  };

  /** Moves a run's `created_at` (the run is locked, so its guard trigger is set aside for the test). */
  const setOpened = (runId: string, at: string) =>
    db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx
        .update(payrollRuns)
        .set({ createdAt: new Date(at) })
        .where(eq(payrollRuns.id, runId));
    });

  it('August: the second pay group makes its file first, then the first; every reference differs', async () => {
    const second = await make(b, b.runs.aug!, '2026-08-31');
    const first = await make(a, a.runs.aug!, '2026-08-31');
    // A's run was opened first, so it is run 01 of the month whatever order the files come in.
    expect((await referencesOf(a.runs.aug!)).every((r) => r.startsWith('P2608R0101-'))).toBe(true);
    expect((await referencesOf(b.runs.aug!)).every((r) => r.startsWith('P2608R0201-'))).toBe(true);
    await expectComplete(a, a.runs.aug!, first);
    await expectComplete(b, b.runs.aug!, second);
    await expectAllDistinct();
  });

  it('September: the first pay group makes its file first, then the second', async () => {
    const first = await make(a, a.runs.sep!, '2026-09-28');
    const second = await make(b, b.runs.sep!, '2026-09-28');
    expect((await referencesOf(a.runs.sep!)).every((r) => r.startsWith('P2609R0101-'))).toBe(true);
    expect((await referencesOf(b.runs.sep!)).every((r) => r.startsWith('P2609R0201-'))).toBe(true);
    await expectComplete(a, a.runs.sep!, first);
    await expectComplete(b, b.runs.sep!, second);
    await expectAllDistinct();
  });

  it('supplementary runs beside the regular ones, opened in the same instant, still differ', async () => {
    // Microseconds zero: what JavaScript would have read back as the same instant for both.
    const instant = '2026-09-28T04:30:00.000Z';
    await setOpened(a.runs.supp!, instant);
    await setOpened(b.runs.supp!, instant);
    const opened = await db()
      .select({ id: payrollRuns.id, createdAt: payrollRuns.createdAt })
      .from(payrollRuns)
      .where(and(eq(payrollRuns.orgId, t.orgId), eq(payrollRuns.kind, 'supplementary')));
    expect(opened).toHaveLength(2);
    expect(opened[0]!.createdAt.getTime()).toBe(opened[1]!.createdAt.getTime());
    // The tie is broken by id.
    const [lower, higher] = [a.runs.supp!, b.runs.supp!].sort();
    const filesA = await make(a, a.runs.supp!, '2026-09-28');
    const filesB = await make(b, b.runs.supp!, '2026-09-28');
    expect((await referencesOf(lower!)).every((r) => r.startsWith('P2608S0101-'))).toBe(true);
    expect((await referencesOf(higher!)).every((r) => r.startsWith('P2608S0201-'))).toBe(true);
    await expectComplete(a, a.runs.supp!, filesA);
    await expectComplete(b, b.runs.supp!, filesB);
    // Beside the regular August runs of both pay groups.
    expect((await referencesOf(a.runs.aug!))[0]).toMatch(/^P2608R/);
    await expectAllDistinct();
  });

  /** Releases the run's first file and has the bank return one person's payment. */
  const returnOne = async (st: Story, runId: string, person: 'asha' | 'bala') => {
    const [file] = await as(st, st.preparer, (s) => listBankFiles(s, { runId }));
    if (file!.status === 'generated')
      await as(st, st.releaser, (s) => releaseBankFile(s, { fileId: file!.id }));
    const personId = st.team.fx.persons[person];
    const [payment] = await db()
      .select({ id: payrollPayments.id })
      .from(payrollPayments)
      .where(and(eq(payrollPayments.runId, runId), eq(payrollPayments.personId, personId)));
    await as(st, st.verifier, (s) =>
      recordPaymentStatus(
        s,
        {
          paymentId: payment!.id,
          status: 'returned',
          reason: 'Account closed',
          date: '2026-09-28',
        },
        { now: st.clock },
      ),
    );
    return personId;
  };

  it('a second file for a run after the first is released keeps its ordinal, even if the run order shifts', async () => {
    const runId = a.runs.sep!;
    const personId = await returnOne(a, runId, 'asha');
    // A's September run now sorts after B's: its place in the month would be 02, but it has made a
    // file as 01, and that never changes.
    await setOpened(runId, '2026-09-29T04:30:00.000Z');
    const before = await referencesOf(runId);
    const [again] = await make(a, runId, '2026-09-29', [personId]);
    expect(again).toMatchObject({ kind: 'reissue', batchNo: 2, people: 1 });
    const after = await referencesOf(runId);
    expect(after.filter((r) => !before.includes(r))).toEqual(['P2609R0102-0001']);
    await expectAllDistinct();
  });

  it('a reference that is taken after all is refused in words, and nothing is made', async () => {
    const runId = b.runs.sep!;
    const personId = await returnOne(b, runId, 'bala');
    // B's next file would use P2609R0202-0001: a stray payment of A's run holds it already.
    await db().execute(sql`
      insert into payroll_payments
        (org_id, run_id, person_id, bank_file_id, reference, amount_enc, bank_account_id, attempt, status)
      select org_id, run_id, person_id, bank_file_id, 'P2609R0202-0001', amount_enc, bank_account_id,
             attempt + 100, 'void'
        from payroll_payments
       where run_id = ${a.runs.sep!}::uuid
       order by created_at, id
       limit 1`);
    const filesBefore = await as(b, b.preparer, (s) => listBankFiles(s, { runId }));
    let error: unknown = null;
    try {
      await make(b, runId, '2026-09-29', [personId]);
    } catch (e) {
      error = e;
    }
    expect((error as Error | null)?.message).toBe('errors.payrollOutputs.referenceTaken');
    expect(isReferenceTaken(error)).toBe(true);
    expect(await as(b, b.preparer, (s) => listBankFiles(s, { runId }))).toHaveLength(
      filesBefore.length,
    );
  });

  it('a clock set back between two runs: the later run takes a free place, two at once a different one each', async () => {
    const supp = [a.runs.supp!, b.runs.supp!];
    // A third supplementary August run has made its file as run 01. The clock was then set back twice,
    // so the other two, opened after it, sort before it: places 1 and 2 of three, 1 already used.
    const third = await as(a, a.preparer, (s) =>
      createRun(s, {
        payGroupId: a.team.payGroupId,
        kind: 'supplementary',
        month: '2026-08',
        label: 'Opened before the clock was set back',
        payDate: '2026-09-28',
      }),
    );
    await db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`
        delete from payroll_payment_events where payment_id in (
          select id from payroll_payments where run_id in (${supp[0]!}::uuid, ${supp[1]!}::uuid))`);
      await tx.delete(payrollPayments).where(inArray(payrollPayments.runId, supp));
      await tx.delete(payrollBankFiles).where(inArray(payrollBankFiles.runId, supp));
      await tx.execute(sql`
        insert into payroll_payments
          (org_id, run_id, person_id, bank_file_id, reference, amount_enc, bank_account_id, attempt, status)
        select org_id, ${third.id}::uuid, person_id, bank_file_id, 'P2608S0101-0001', amount_enc,
               bank_account_id, 1, 'prepared'
          from payroll_payments where run_id = ${a.runs.aug!}::uuid order by created_at, id limit 1`);
    });
    await setOpened(third.id, '2026-09-28T06:00:00.000Z');
    await setOpened(a.runs.supp!, '2026-09-28T05:00:00.000Z');
    await setOpened(b.runs.supp!, '2026-09-28T05:30:00.000Z');

    const file = (st: Story, s: ScopedSession) =>
      generateBankFiles(
        s,
        {
          runId: st.runs.supp!,
          layoutId,
          debitAccountId: st.debitAccountId!,
          valueDate: '2026-09-28',
        },
        { store: store.store },
      );
    let pid = 0;
    let second: Promise<unknown> = Promise.resolve();
    // A's file is made and its transaction held open until B's waits for it.
    const first = as(a, a.preparer, async (s) => {
      const made = await file(a, s);
      second = as(b, b.preparer, async (other) => {
        await other.tx.execute(sql`set local lock_timeout = '20s'`);
        const { rows } = await other.tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid`,
        );
        pid = rows[0]!.pid;
        return file(b, other);
      }).catch((error: unknown) => error);
      await expect
        .poll(
          async () =>
            (
              await t.client.pool.query<{ n: number }>(
                `select count(*)::int as n from pg_stat_activity
                  where pid = $1 and wait_event_type = 'Lock'`,
                [pid],
              )
            ).rows[0]!.n,
          { timeout: 15_000, interval: 25 },
        )
        .toBe(1);
      return made;
    });
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    // A's place (1) is taken, so it has the lowest free one, which was B's; B then has the next.
    expect((await referencesOf(a.runs.supp!)).every((r) => r.startsWith('P2608S0201-'))).toBe(true);
    expect((await referencesOf(b.runs.supp!)).every((r) => r.startsWith('P2608S0301-'))).toBe(true);
    await expectAllDistinct();
  });
});
