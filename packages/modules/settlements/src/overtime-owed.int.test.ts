import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  personOvertimeClasses,
  settlementOvertimeOwed,
} from '@solarhr/db';
import { approveRequest } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { requestDuty } from '@solarhr/module-attendance';
import {
  addFormerEmployees,
  approveRun,
  createRun,
  getPersonSheet,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
  runComputeSweep,
  sendForVerification as sendRun,
  verifyRun,
} from '@solarhr/module-payroll-run';
import { preCloseChecks } from '@solarhr/module-period-close';
import {
  approveSettlement,
  chooseOvertime,
  getSettlement,
  sendForVerification,
  startSettlement,
  verifySettlement,
} from './index';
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
 * A leaver with approved overtime in a month still open, whom HR settles now: the settlement goes
 * ahead without it and records it as owed, the leaving month's run leaves it out, every month's
 * close lists it, and a supplementary run after exit pays it once. Invented team; every date fixed
 * and the clocks pinned.
 */

const gate = await databaseTestGate();
const WORK_DAY = '2026-09-10';

describe.skipIf(!gate.available)('overtime owed to a leaver (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;
  let chetanId: string;
  let settlementId: string;

  const view = () => as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
  const owed = () =>
    t.client.db
      .select()
      .from(settlementOvertimeOwed)
      .where(eq(settlementOvertimeOwed.settlementId, settlementId));
  const listed = async (periodId: string, now: Date) =>
    (await as(st, st.team.hr, (s) => preCloseChecks(s, { periodId }, { now }))).checks.find(
      (c) => c.key === 'leaver_extra_owed',
    )?.count ?? 0;
  /** Computes a run and takes it to locked, by three different people. */
  const toLocked = async (runId: string, now: Date) => {
    await as(st, st.preparer, (s) => queueCompute(s, { runId }, { now }));
    expect((await runComputeSweep(t.client.db, { now })).failed).toBe(0);
    await as(st, st.preparer, (s) => sendRun(s, { runId }));
    const variance = await as(st, st.verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length)
      await as(st, st.verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId }));
    await as(st, st.approver, (s) => approveRun(s, { runId }));
    await as(st, st.preparer, (s) => lockRun(s, { runId }));
  };
  const linesOf = async (runId: string) =>
    (await as(st, st.preparer, (s) => getPersonSheet(s, { runId, personId: chetanId }))).sections
      .flatMap((section) => section.lines.map((line) => line.label))
      .filter((label) => label.startsWith('Overtime'));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    st = await startStory(t, { prefix: 'OTO' });
    await lockAugust(st);
    chetanId = st.team.fx.persons.chetan;
    await t.client.db.insert(personOvertimeClasses).values({
      orgId: t.orgId,
      personId: chetanId,
      overtimeClass: 'eligible',
      effectiveFrom: '2026-08-26',
      reason: 'Duties checked.',
      status: 'approved',
      decidedAt: new Date('2026-08-20T00:00:00Z'),
      decidedBy: t.userId('admin'),
    });
    pinAllClocks(at('2026-09-09'));
    const request = await as(st, st.employees.chetan, (s) =>
      requestDuty(
        s,
        {
          workDate: WORK_DAY,
          kind: 'overtime',
          plannedMinutes: 120,
          reason: 'Commissioning check',
        },
        { now: at('2026-09-09') },
      ),
    );
    const [pending] = await t.client.db
      .select({ approver: approvalAssignments.approverId, id: approvalRequests.id })
      .from(approvalRequests)
      .innerJoin(approvalAssignments, eq(approvalAssignments.requestId, approvalRequests.id))
      .where(and(eq(approvalRequests.orgId, t.orgId), eq(approvalRequests.entityId, request.id)));
    const manager = Object.values(st.team.managers).find((m) => m.userId === pending!.approver)!;
    await as(st, manager, (s) =>
      approveRequest(s, pending!.id, { comment: null }, { now: at('2026-09-09') }),
    );
    pinAllClocks(at('2026-09-20'));
    const row = await as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId: chetanId,
          lastWorkingDay: '2026-09-18',
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 30,
        },
        { now: at('2026-09-20') },
      ),
    );
    settlementId = row.id;
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await t?.drop();
  });

  it('waits until HR chooses, and settles now when they say so', async () => {
    const open = 'OVERTIME_MONTH_OPEN:2026-08-26:2026-09-25';
    expect((await view()).problems).toContain(open);
    await as(st, st.preparer, (s) =>
      chooseOvertime(s, { id: settlementId, choice: 'close_first' }),
    );
    expect((await view()).problems).toContain(open);
    await expect(
      as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId })),
    ).rejects.toThrow();
    await as(st, st.preparer, (s) => chooseOvertime(s, { id: settlementId, choice: 'settle_now' }));
    const chosen = await view();
    expect(chosen.problems).toEqual([]);
    expect(chosen.warnings).toContain('OVERTIME_OWED_AFTER_EXIT:2026-08-26:2026-09-25:120:1');
    expect(await owed()).toMatchObject([
      { periodFrom: '2026-08-26', minutes: 120, days: 1, paidRunId: null },
    ]);
    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id: settlementId }));
    await as(st, st.approver, (s) => approveSettlement(s, { id: settlementId }));
  });

  it('keeps it out of the leaving month’s run, which pays the settlement as approved', async () => {
    pinAllClocks(at('2026-09-28'));
    st.periods.sep = await closeAttendancePeriod(st.t, st.team, {
      from: '2026-08-26',
      to: '2026-09-25',
      now: at('2026-09-28'),
      overtime: [{ person: 'chetan', date: WORK_DAY, out: '20:00' }],
    });
    expect(await listed(st.periods.sep, at('2026-09-28'))).toBe(1);
    await addBank(st, 'dev', 7, 31);
    const run = await as(st, st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    await toLocked(run.id, at('2026-09-28'));
    expect(await linesOf(run.id)).toEqual([]);
    await as(st, st.verifier, (s) =>
      recordPayment(
        s,
        { runId: run.id, paidOn: '2026-09-28', bankReference: 'FNF-TEST-003' },
        { now: at('2026-09-28') },
      ),
    );
    expect((await view()).status).toBe('paid');
    expect(await owed()).toMatchObject([{ paidRunId: null }]);
  });

  it('pays it after exit, once', async () => {
    const now = at('2026-10-28');
    pinAllClocks(now);
    st.periods.oct = await closeAttendancePeriod(st.t, st.team, {
      from: '2026-09-26',
      to: '2026-10-25',
      holidays: ['2026-10-02'],
      now,
    });
    const regular = await as(st, st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-10' }),
    );
    await toLocked(regular.id, now);
    const after = await as(st, st.preparer, (s) =>
      createRun(s, {
        payGroupId: st.team.payGroupId,
        kind: 'supplementary',
        month: '2026-10',
        label: 'Owed on leaving',
        payDate: '2026-10-28',
      }),
    );
    await as(st, st.preparer, (s) =>
      addFormerEmployees(s, { runId: after.id, personIds: [chetanId] }),
    );
    await toLocked(after.id, now);
    expect(await linesOf(after.id)).toEqual(['Overtime, owed on leaving']);
    expect(await owed()).toMatchObject([{ paidRunId: after.id }]);
    expect(await listed(st.periods.oct, now)).toBe(0);
  });
});
