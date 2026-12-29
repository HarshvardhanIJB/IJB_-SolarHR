import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  periodCloseSnapshotPeople,
  personOvertimeClasses,
} from '@solarhr/db';
import { approveRequest } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { requestDuty } from '@solarhr/module-attendance';
import {
  approveRun,
  createRun,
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
  lockAugust,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * A leaver with approved overtime in the month they leave: the settlement says so, with the month,
 * and waits while HR has chosen nothing; once the month is closed the overtime is in its figures,
 * and the run that pays the settlement pays it. Invented team; every date fixed and the clocks
 * pinned. Settling now instead is in overtime-owed.int.test.ts.
 */

const gate = await databaseTestGate();
const WORK_DAY = '2026-09-10';
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as Error).message;
  }
};

describe.skipIf(!gate.available)('a leaver with approved overtime (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;
  let chetanId: string;
  let settlementId: string;

  const problems = async () =>
    (await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }))).problems;
  const figures = async () =>
    (
      await as(st, st.preparer, (s) =>
        getSettlementFigures(s, { id: settlementId, reason: 'Overtime test check' }),
      )
    ).result;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    st = await startStory(t, { prefix: 'OTL' });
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
    // Asked the day before, and approved by their manager before the work.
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
      .select({ id: approvalRequests.id, approver: approvalAssignments.approverId })
      .from(approvalRequests)
      .innerJoin(approvalAssignments, eq(approvalAssignments.requestId, approvalRequests.id))
      .where(and(eq(approvalRequests.orgId, t.orgId), eq(approvalRequests.entityId, request.id)));
    const manager = Object.values(st.team.managers).find((m) => m.userId === pending!.approver)!;
    await as(st, manager, (s) =>
      approveRequest(s, pending!.id, { comment: null }, { now: at('2026-09-09') }),
    );
    pinAllClocks(at('2026-09-20'));
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await t?.drop();
  });

  it('says which month is still open and cannot be sent for verification', async () => {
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
    expect(await problems()).toContain('OVERTIME_MONTH_OPEN:2026-08-26:2026-09-25');
    expect(
      await refusal(as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }))),
    ).not.toBe('NOT REFUSED');
  });

  it('carries the overtime once the month is closed, and is paid with it', async () => {
    pinAllClocks(at('2026-09-28'));
    st.periods.sep = await closeAttendancePeriod(st.t, st.team, {
      from: '2026-08-26',
      to: '2026-09-25',
      now: at('2026-09-28'),
      overtime: [{ person: 'chetan', date: WORK_DAY, out: '20:00' }],
    });
    const [snapshot] = await t.client.db
      .select({ statutory: periodCloseSnapshotPeople.overtimeStatutory })
      .from(periodCloseSnapshotPeople)
      // August is closed too: September's.
      .where(
        and(
          eq(periodCloseSnapshotPeople.personId, chetanId),
          eq(periodCloseSnapshotPeople.periodId, st.periods.sep!),
        ),
      );
    expect(snapshot!.statutory).toMatchObject({ minutes: 120, basis: 'daily' });

    await as(st, st.preparer, (s) => recomputeSettlement(s, { id: settlementId }));
    expect(await problems()).toEqual([]);
    const overtime = (await figures())!.lines.find((l) => l.code.endsWith('ot.overtime'));
    expect(overtime).toBeDefined();
    expect(overtime!.amount).toBeGreaterThan(0n);
    // Eligible, with nothing statutory binding: the company's own line, as for anyone.
    expect(overtime!.labelKey).toBe('Overtime');

    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id: settlementId }));
    await as(st, st.approver, (s) => approveSettlement(s, { id: settlementId }));

    await addBank(st, 'dev', 7, 31);
    const run = await as(st, st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    await as(st, st.preparer, (s) => queueCompute(s, { runId: run.id }, { now: at('2026-09-28') }));
    expect((await runComputeSweep(t.client.db, { now: at('2026-09-28') })).failed).toBe(0);
    await as(st, st.preparer, (s) => sendRun(s, { runId: run.id }));
    const variance = await as(st, st.verifier, (s) => getVariance(s, { runId: run.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length)
      await as(st, st.verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(st, st.approver, (s) => approveRun(s, { runId: run.id }));
    await as(st, st.preparer, (s) => lockRun(s, { runId: run.id }));
    await as(st, st.verifier, (s) =>
      recordPayment(
        s,
        { runId: run.id, paidOn: '2026-09-28', bankReference: 'FNF-TEST-002' },
        { now: at('2026-09-28') },
      ),
    );
    const paid = await as(st, st.preparer, (s) =>
      getSettlement(s, { id: settlementId }, { now: at('2026-09-28') }),
    );
    expect(paid.status).toBe('paid');
  });
});
