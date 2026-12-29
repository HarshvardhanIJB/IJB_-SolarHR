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
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * The one case a payment after exit goes past an unpaid settlement, by the real rule: a settlement
 * with nothing to pay and extra work owed, once the run that carries it is locked. The leaver was
 * absent without leave on every working day of the attendance month September pays from, left on 28
 * September and worked approved overtime that day, which the next attendance month holds. The
 * company pays by days on a 24-day month and paid them nothing earlier in the year. Invented team;
 * every date fixed.
 */

const gate = await databaseTestGate();
/** The working days of the attendance month 26 August to 25 September. */
const AWAY = [
  ...['08-26', '08-27', '08-28', '08-31', '09-01', '09-02', '09-03', '09-04'],
  ...['09-07', '09-08', '09-09', '09-10', '09-11', '09-14', '09-15', '09-16'],
  ...['09-17', '09-18', '09-21', '09-22', '09-23', '09-24', '09-25'],
].map((day) => `2026-${day}`);
const WORKED = '2026-09-28';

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
  const start = (personId: string, lastWorkingDay: string) =>
    as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId,
          lastWorkingDay,
          reason: 'resignation',
          noticeServedDays: 0,
          noticeRequiredDays: 30,
        },
        { now: at('2026-09-29') },
      ),
    );

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    // The company pays every allowance by days worked and pro-rates on a 24-day month, so a month
    // whose working days were all absent pays nothing although the person left after the 25th.
    // Test data: the seeded policy and structure are changed before anything reads them.
    await t.client.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(
        sql`update salary_structure_versions set components = (select jsonb_agg(c || '{"prorate": true}'::jsonb order by n) from jsonb_array_elements(components) with ordinality as x(c, n)) where org_id = ${t.orgId}`,
      );
      await tx.execute(
        sql`update rule_versions set "values" = jsonb_set(jsonb_set("values", '{proration_method,value}', '"fixed_days"'), '{proration_fixed_days,value}', '"24"') where org_id = ${t.orgId} and pack_key = 'payroll_policy'`,
      );
      await tx.execute(
        sql`update rule_revisions set revision = revision + 1 where org_id = ${t.orgId}`,
      );
    });
    // August is left unpaid: with no wage earlier in the year there is no ex gratia to pay either.
    st = await startStory(t, { prefix: 'NPO' });
    chetanId = st.team.fx.persons.chetan;
    pinAllClocks(at('2026-09-29'));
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
      consentAt: new Date('2026-09-20T00:00:00Z'),
      decidedAt: new Date('2026-09-20T00:00:00Z'),
    });
    await closeAttendancePeriod(st.t, st.team, {
      from: '2026-08-26',
      to: '2026-09-25',
      absences: AWAY.map((date) => ({ person: 'chetan' as const, date })),
      now: at('2026-09-29'),
    });
    await addWorkedDay(t.client.db, t.orgId, chetanId, WORKED, '09:00', '20:00');
    await as(st, st.team.hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [chetanId], from: WORKED, to: WORKED },
        { now: at('2026-09-29') },
      ),
    );
    // Test data only: no leave to encash, or there would be something to pay.
    await t.client.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.delete(leaveLedgerEntries).where(eq(leaveLedgerEntries.personId, chetanId));
    });
    id = (await start(chetanId, WORKED)).id;
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await t?.drop();
  });

  it('has nothing to pay, and the next month’s overtime owed with nothing asked', async () => {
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
    ).toMatchObject([{ periodFrom: '2026-09-26', minutes: 120, paidAt: null }]);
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
    await addBank(st, 'dev', 7, 31);
    const regular = await run('regular', '2026-09');
    await compute(regular);
    await as(st, st.preparer, (s) =>
      excludePerson(s, { runId: regular, personId: chetanId, reason: 'Settled separately.' }),
    );
    await compute(regular);
    await lock(regular);

    // A settlement made after a run locked with the person in it: that run counts as carrying it,
    // having recorded their last salary. Such a full-month settlement cannot be approved.
    const later = (await start(st.team.fx.persons.asha, '2026-09-04')).id;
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
    // Locked, but the owed month is still open: there is no amount yet, and nothing goes past.
    expect((await finding())?.only).toBeUndefined();

    await closeAttendancePeriod(st.t, st.team, {
      from: '2026-09-26',
      to: '2026-10-25',
      holidays: ['2026-10-02'],
      overtime: [{ person: 'chetan', date: WORKED, out: '20:00' }],
      now: at('2026-10-28'),
    });
    expect(await finding()).toMatchObject({
      reason: 'settlement_unpaid',
      only: ['overtime_owed'],
      moneyDue: true,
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
