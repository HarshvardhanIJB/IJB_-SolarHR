import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { leaveLedgerEntries } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  approveRun,
  createRun,
  excludePerson,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
  runComputeSweep,
  sendForVerification as sendRun,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  approveSettlement,
  getSettlement,
  getSettlementFigures,
  recomputeSettlement,
  sendForVerification,
  startSettlement,
  verifySettlement,
} from './index';
import {
  addBank,
  as,
  at,
  closeAttendancePeriod,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * A settlement with nothing to pay, approved after the leaving month's regular run was locked without
 * the person: a supplementary run of that month still carries it and it reads paid, so payments after
 * exit are not refused for good. Invented team; every date fixed and the clocks pinned.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('a settlement with nothing to pay (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;
  let chetanId: string;

  const run = async (kind: 'regular' | 'supplementary', label?: string) =>
    (
      await as(st, st.preparer, (s) =>
        createRun(s, {
          payGroupId: st.team.payGroupId,
          kind,
          month: '2026-09',
          ...(label ? { label, payDate: '2026-10-28' } : {}),
        }),
      )
    ).id;
  const compute = async (runId: string) => {
    const now = at('2026-10-28');
    await as(st, st.preparer, (s) => queueCompute(s, { runId }, { now }));
    expect((await runComputeSweep(t.client.db, { now })).failed).toBe(0);
  };
  const paid = async (runId: string, reference: string) => {
    await as(st, st.preparer, (s) => sendRun(s, { runId }));
    const variance = await as(st, st.verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length)
      await as(st, st.verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId }));
    await as(st, st.approver, (s) => approveRun(s, { runId }));
    await as(st, st.preparer, (s) => lockRun(s, { runId }));
    await as(st, st.verifier, (s) =>
      recordPayment(
        s,
        { runId, paidOn: '2026-10-28', bankReference: reference },
        { now: at('2026-10-28') },
      ),
    );
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    // The company pays every allowance by days worked (the seeded structure pays two whole), so a
    // month wholly absent pays nothing. Test data, changed before anyone is paid on it.
    await t.client.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(
        sql`update salary_structure_versions set components = (select jsonb_agg(c || '{"prorate": true}'::jsonb order by n) from jsonb_array_elements(components) with ordinality as x(c, n)) where org_id = ${t.orgId}`,
      );
    });
    st = await startStory(t, { prefix: 'NPX' });
    // August is left unpaid: with no wage earlier in the year there is no ex gratia to pay either.
    chetanId = st.team.fx.persons.chetan;
    pinAllClocks(at('2026-10-28'));
    // Absent without leave on every day still employed in September: the month earns nothing.
    await closeAttendancePeriod(st.t, st.team, {
      from: '2026-08-26',
      to: '2026-09-25',
      absences: ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04'].map((date) => ({
        person: 'chetan' as const,
        date,
      })),
      now: at('2026-10-28'),
    });
    // Test data only: no leave to encash, or there would be something to pay.
    await t.client.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.delete(leaveLedgerEntries).where(eq(leaveLedgerEntries.personId, chetanId));
    });
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await t?.drop();
  });

  it('is carried by a supplementary run of the month and reads paid', async () => {
    const { id } = await as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId: chetanId,
          lastWorkingDay: '2026-09-04',
          reason: 'resignation',
          noticeServedDays: 0,
          noticeRequiredDays: 30,
        },
        { now: at('2026-10-28') },
      ),
    );
    await addBank(st, 'dev', 7, 31);
    const regular = await run('regular');
    await compute(regular);
    await as(st, st.preparer, (s) =>
      excludePerson(s, { runId: regular, personId: chetanId, reason: 'Settled separately.' }),
    );
    await compute(regular);
    await paid(regular, 'NPX-SEP-001');

    await as(st, st.preparer, (s) => recomputeSettlement(s, { id }));
    await as(st, st.preparer, (s) => sendForVerification(s, { id }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id }));
    await as(st, st.approver, (s) => approveSettlement(s, { id }));
    const { result } = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id, reason: 'Nothing payable check' }),
    );
    expect(result!.totals.payable).toBe(0n);
    expect(result!.totals.recoverable > 0n).toBe(true);

    const carried = await run('supplementary', 'Final settlements of September');
    await compute(carried);
    await paid(carried, 'NPX-SEP-002');
    expect((await as(st, st.preparer, (s) => getSettlement(s, { id }))).status).toBe('paid');
  });
});
