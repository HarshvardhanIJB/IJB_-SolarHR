import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  attendanceDutyRequests,
  leaveLedgerEntries,
  payrollPayGroups,
  personOvertimeClasses,
  settlementOvertimeOwed,
  settlements,
} from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { recomputeForPeople } from '@solarhr/module-attendance';
import { convertAbsenceToLossOfPay } from '@solarhr/module-leave';
import {
  addFormerEmployees,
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
import { addWorkedDay } from '@solarhr/module-period-close/testing';
import {
  approveSettlement,
  chooseOvertime,
  getSettlement,
  getSettlementFigures,
  sendForVerification,
  startSettlement,
  verifySettlement,
} from './index';
import { settlementFindings } from './payroll';
import { carriedByLockedRun } from './settlements';
import {
  addBank,
  as,
  at,
  closeAttendancePeriod,
  lockAugust,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * The one case a payment after exit goes past an unpaid settlement, by the real rule: a settlement
 * with nothing to pay and extra work owed, once the run that carries it is locked. The leaver was
 * absent without leave on every day still employed in September, and worked approved overtime on 27
 * August, which the September attendance month holds. Invented team; every date fixed.
 */

const gate = await databaseTestGate();
const AWAY = ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04'];
const WORKED = '2026-08-27';

describe.skipIf(!gate.available)('owed work past a settlement with nothing to pay', () => {
  let t: SeededTestDatabase;
  let st: Story;
  let chetanId: string;
  let id: string;

  const view = () => as(st, st.preparer, (s) => getSettlement(s, { id }));
  const finding = async () =>
    (await as(st, st.preparer, (s) => settlementFindings(s, [chetanId]))).get(chetanId);
  const run = async (kind: 'regular' | 'supplementary', month: string, label?: string) =>
    (
      await as(st, st.preparer, (s) =>
        createRun(s, {
          payGroupId: st.team.payGroupId,
          kind,
          month,
          ...(label ? { label, payDate: '2026-10-28' } : {}),
        }),
      )
    ).id;
  const compute = async (runId: string) => {
    const now = at('2026-10-28');
    await as(st, st.preparer, (s) => queueCompute(s, { runId }, { now }));
    expect((await runComputeSweep(t.client.db, { now })).failed).toBe(0);
  };
  const lock = async (runId: string) => {
    await as(st, st.preparer, (s) => sendRun(s, { runId }));
    const variance = await as(st, st.verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length)
      await as(st, st.verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId }));
    await as(st, st.approver, (s) => approveRun(s, { runId }));
    await as(st, st.preparer, (s) => lockRun(s, { runId }));
  };
  const record = (runId: string, reference: string) =>
    as(st, st.verifier, (s) =>
      recordPayment(
        s,
        { runId, paidOn: '2026-10-28', bankReference: reference },
        { now: at('2026-10-28') },
      ),
    );
  const start = (personId: string) =>
    as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId,
          lastWorkingDay: '2026-09-04',
          reason: 'resignation',
          noticeServedDays: 0,
          noticeRequiredDays: 30,
        },
        { now: at('2026-09-07') },
      ),
    );

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    st = await startStory(t, { prefix: 'NPO' });
    await lockAugust(st);
    chetanId = st.team.fx.persons.chetan;
    pinAllClocks(at('2026-09-07'));
    await t.client.db.insert(personOvertimeClasses).values({
      orgId: t.orgId,
      personId: chetanId,
      overtimeClass: 'eligible',
      effectiveFrom: '2026-08-01',
      reason: 'Duties checked.',
      status: 'approved',
      decidedAt: new Date('2026-07-30T00:00:00Z'),
      decidedBy: t.userId('admin'),
    });
    await t.client.db.insert(attendanceDutyRequests).values({
      orgId: t.orgId,
      personId: chetanId,
      workDate: WORKED,
      kind: 'overtime',
      plannedMinutes: 120,
      reason: 'Commissioning check',
      status: 'approved',
      consentAt: new Date('2026-08-20T00:00:00Z'),
      decidedAt: new Date('2026-08-20T00:00:00Z'),
    });
    await addWorkedDay(t.client.db, t.orgId, chetanId, WORKED, '09:00', '20:00');
    // Only the days that matter: any other written down now, before its punches, would stay absent.
    for (const [from, to] of [
      [WORKED, WORKED],
      [AWAY[0]!, AWAY.at(-1)!],
    ] as const)
      await as(st, st.team.hr, (s) =>
        recomputeForPeople(s, { personIds: [chetanId], from, to }, { now: at('2026-09-07') }),
      );
    for (const date of AWAY)
      await as(st, st.team.hr, (s) =>
        convertAbsenceToLossOfPay(
          s,
          { personId: chetanId, date, reason: 'Absent without leave.' },
          { now: at('2026-09-07') },
        ),
      );
    // Test data only: no leave to encash, or there would be something to pay.
    await t.client.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.delete(leaveLedgerEntries).where(eq(leaveLedgerEntries.personId, chetanId));
    });
    id = (await start(chetanId)).id;
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await t?.drop();
  });

  it('settles now with nothing to pay and the month’s overtime owed', async () => {
    await as(st, st.preparer, (s) => chooseOvertime(s, { id, choice: 'settle_now' }));
    expect((await view()).problems).toEqual([]);
    await as(st, st.preparer, (s) => sendForVerification(s, { id }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id }));
    await as(st, st.approver, (s) => approveSettlement(s, { id }));
    const { result } = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id, reason: 'Nothing payable check' }),
    );
    expect(result!.totals.payable).toBe(0n);
    expect(result!.totals.recoverable > 0n).toBe(true);
    expect(
      await t.client.db
        .select()
        .from(settlementOvertimeOwed)
        .where(eq(settlementOvertimeOwed.settlementId, id)),
    ).toMatchObject([{ periodFrom: '2026-08-26', minutes: 120, paidAt: null }]);
  });

  it('names why no run can be made for the month, while that is so', async () => {
    const active = (on: boolean) =>
      t.client.db
        .update(payrollPayGroups)
        .set({ active: on })
        .where(eq(payrollPayGroups.id, st.team.payGroupId));
    await active(false);
    expect((await finding())?.noPayRun).toEqual({ month: '2026-09', why: 'group_inactive' });
    await active(true);
    expect((await finding())?.noPayRun).toBeUndefined();
  });

  it('lets the owed work past only once the carrying run is locked, and pays it', async () => {
    pinAllClocks(at('2026-10-28'));
    await closeAttendancePeriod(st.t, st.team, {
      from: '2026-08-26',
      to: '2026-09-25',
      absences: AWAY.map((date) => ({ person: 'chetan' as const, date })),
      overtime: [{ person: 'chetan', date: WORKED, out: '20:00' }],
      now: at('2026-10-28'),
    });
    await addBank(st, 'dev', 7, 31);
    const regular = await run('regular', '2026-09');
    await compute(regular);
    await as(st, st.preparer, (s) =>
      excludePerson(s, { runId: regular, personId: chetanId, reason: 'Settled separately.' }),
    );
    await lock(regular);

    // A settlement made after a run locked with the person in it: that run counts as carrying it,
    // having recorded their last salary. Such a full-month settlement cannot be approved.
    const later = (await start(st.team.fx.persons.asha)).id;
    const [laterRow] = await t.client.db
      .select()
      .from(settlements)
      .where(and(eq(settlements.id, later), eq(settlements.orgId, t.orgId)));
    expect(await as(st, st.preparer, (s) => carriedByLockedRun(s, laterRow!))).toBe(true);
    expect((await as(st, st.preparer, (s) => getSettlement(s, { id: later }))).problems).toContain(
      'FINAL_MONTH_LOCKED',
    );
    await record(regular, 'NPO-SEP-001');

    const carried = await run('supplementary', '2026-09', 'Final settlements of September');
    await compute(carried);
    expect((await finding())?.only).toBeUndefined();
    await lock(carried);
    expect(await finding()).toMatchObject({
      reason: 'settlement_unpaid',
      only: ['overtime_owed'],
      moneyDue: true,
    });

    await closeAttendancePeriod(st.t, st.team, {
      from: '2026-09-26',
      to: '2026-10-25',
      holidays: ['2026-10-02'],
      now: at('2026-10-28'),
    });
    const october = await run('regular', '2026-10');
    await compute(october);
    await lock(october);
    await record(october, 'NPO-OCT-001');
    const after = await run('supplementary', '2026-10', 'Owed on leaving');
    await as(st, st.preparer, (s) =>
      addFormerEmployees(s, { runId: after, personIds: [chetanId] }),
    );
    await compute(after);
    await lock(after);
    await record(after, 'NPO-OCT-002');
    expect(
      await t.client.db
        .select({ paidRunId: settlementOvertimeOwed.paidRunId })
        .from(settlementOvertimeOwed)
        .where(eq(settlementOvertimeOwed.settlementId, id)),
    ).toEqual([{ paidRunId: after }]);
    // The carrying run's payment recorded last: the settlement reads paid.
    expect((await view()).status).toBe('approved');
    await record(carried, 'NPO-SEP-002');
    expect((await view()).status).toBe('paid');
  });
});
