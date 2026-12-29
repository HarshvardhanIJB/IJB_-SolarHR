import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  personOvertimeClasses,
  settlementOvertimeOwed,
  settlements,
} from '@solarhr/db';
import { approveRequest } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { requestDuty } from '@solarhr/module-attendance';
import { proposePayAssignment } from '@solarhr/module-compensation';
import {
  addFormerEmployees,
  approveRun,
  createRun,
  excludePerson,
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
import type { SettlementResult } from '@solarhr/payroll';
import {
  approveSettlement,
  getSettlement,
  sendForVerification,
  startSettlement,
  verifySettlement,
} from './index';
import { SEAL } from './constants';
import { sealJson, unsealJson } from './context';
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
 * A leaver who goes after the attendance month their last pay reads, with approved work in the month
 * after it, and a settlement with nothing payable. The work is recorded as owed with nothing asked of
 * HR, and paid after exit through to a recorded payment before the leaving month's own run has
 * carried the settlement; that run then pays the settlement, and the work is not paid again. Invented
 * team; every date fixed and the clocks pinned.
 *
 * It does not show that the tax is right in this order, and it is not: with tax due, the payment
 * after exit is taxed without the leaving month's salary (not yet paid), and that month's run never
 * counts a later month's payment, so the tax on it is deducted by neither. See the handoff.
 */

const gate = await databaseTestGate();
const LATER_DAY = '2026-09-28';

describe.skipIf(!gate.available)('work owed for a later month (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;
  let ashaId: string;
  let settlementId: string;
  let regularSep: string;

  const view = () => as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
  const owed = () =>
    t.client.db
      .select()
      .from(settlementOvertimeOwed)
      .where(eq(settlementOvertimeOwed.settlementId, settlementId));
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
  /** Computes a run, takes it to locked by three different people, and records its payment. */
  const paid = async (runId: string, reference: string) => {
    await compute(runId);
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
  const overtimeLines = async (runId: string) =>
    (await as(st, st.preparer, (s) => getPersonSheet(s, { runId, personId: ashaId }))).sections
      .flatMap((section) => section.lines.map((line) => line.label))
      .filter((label) => label.startsWith('Overtime'));
  /** Test data only: an approved settlement's figures do not change in the product. */
  const setResult = (resultEnc: string) =>
    t.client.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.update(settlements).set({ resultEnc }).where(eq(settlements.id, settlementId));
    });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    st = await startStory(t, { prefix: 'OTX' });
    await lockAugust(st);
    ashaId = st.team.fx.persons.asha;
    // Paid enough that tax is due in the leaving month (invented): the point of the order.
    pinAllClocks(at('2026-09-01'));
    const revised = await as(st, st.team.hr, (s) =>
      proposePayAssignment(s, st.team.employments.asha, {
        annualPay: '2400000000',
        effectiveFrom: '2026-09-01',
        reason: 'revision',
        note: 'Test revision.',
      }),
    );
    await as(st, st.team.reviewer, (s) =>
      approveRequest(s, revised.approvalRequestId, { comment: null }, { now: at('2026-09-01') }),
    );
    await t.client.db.insert(personOvertimeClasses).values({
      orgId: t.orgId,
      personId: ashaId,
      overtimeClass: 'eligible',
      effectiveFrom: '2026-08-26',
      reason: 'Duties checked.',
      status: 'approved',
      decidedAt: new Date('2026-08-20T00:00:00Z'),
      decidedBy: t.userId('admin'),
    });
    pinAllClocks(at('2026-09-24'));
    const request = await as(st, st.employees.asha, (s) =>
      requestDuty(
        s,
        {
          workDate: LATER_DAY,
          kind: 'overtime',
          plannedMinutes: 120,
          reason: 'Commissioning check',
        },
        { now: at('2026-09-24') },
      ),
    );
    const [pending] = await t.client.db
      .select({ approver: approvalAssignments.approverId, id: approvalRequests.id })
      .from(approvalRequests)
      .innerJoin(approvalAssignments, eq(approvalAssignments.requestId, approvalRequests.id))
      .where(and(eq(approvalRequests.orgId, t.orgId), eq(approvalRequests.entityId, request.id)));
    const manager = Object.values(st.team.managers).find((m) => m.userId === pending!.approver)!;
    await as(st, manager, (s) =>
      approveRequest(s, pending!.id, { comment: null }, { now: at('2026-09-24') }),
    );
    pinAllClocks(at('2026-10-01'));
    const row = await as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId: ashaId,
          lastWorkingDay: '2026-09-30',
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 30,
        },
        { now: at('2026-10-01') },
      ),
    );
    settlementId = row.id;
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await t?.drop();
  });

  it('records the month after the one read as owed, asking HR nothing', async () => {
    const found = await view();
    expect(found.problems).toEqual([]);
    expect(found.warnings).toContain('OVERTIME_OWED_AFTER_EXIT:2026-09-26:2026-10-25:120:1');
    expect(await owed()).toMatchObject([{ periodFrom: '2026-09-26', days: 1, paidAt: null }]);
    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id: settlementId }));
    await as(st, st.approver, (s) => approveSettlement(s, { id: settlementId }));
  });

  it('pays it through to a recorded payment before the leaving month’s run has carried the rest', async () => {
    const [kept] = await t.client.db
      .select({ resultEnc: settlements.resultEnc })
      .from(settlements)
      .where(eq(settlements.id, settlementId));
    const result = await as(st, st.preparer, (s) =>
      unsealJson<SettlementResult>(s, SEAL.result, kept!.resultEnc!),
    );
    // As though nothing were payable under it: no run has anything of it to pay.
    await setResult(
      await as(st, st.preparer, (s) =>
        sealJson(s, SEAL.result, { ...result, totals: { ...result.totals, payable: 0n } }),
      ),
    );
    pinAllClocks(at('2026-10-28'));
    await closeAttendancePeriod(st.t, st.team, {
      from: '2026-08-26',
      to: '2026-09-25',
      now: at('2026-10-28'),
    });
    await closeAttendancePeriod(st.t, st.team, {
      from: '2026-09-26',
      to: '2026-10-25',
      holidays: ['2026-10-02'],
      overtime: [{ person: 'asha', date: LATER_DAY, out: '20:00' }],
      now: at('2026-10-28'),
    });
    await addBank(st, 'dev', 7, 31);
    // The leaving month's regular run goes without them.
    regularSep = await run('regular', '2026-09');
    await compute(regularSep);
    await as(st, st.preparer, (s) =>
      excludePerson(s, { runId: regularSep, personId: ashaId, reason: 'Settled separately.' }),
    );
    await paid(regularSep, 'OTX-SEP-001');
    await paid(await run('regular', '2026-10'), 'OTX-OCT-001');
    const after = await run('supplementary', '2026-10', 'Owed on leaving');
    await as(st, st.preparer, (s) => addFormerEmployees(s, { runId: after, personIds: [ashaId] }));
    await paid(after, 'OTX-OCT-002');
    expect(await overtimeLines(after)).toEqual(['Overtime, owed on leaving']);
    expect(await owed()).toMatchObject([{ paidRunId: after }]);

    // Then the leaving month's own run carries the settlement, and pays no overtime again.
    await setResult(kept!.resultEnc!);
    const carried = await run('supplementary', '2026-09', 'Final settlements of September');
    await paid(carried, 'OTX-SEP-002');
    expect((await view()).status).toBe('paid');
    expect(await overtimeLines(carried)).toEqual([]);
    expect(await owed()).toMatchObject([{ paidRunId: after }]);
  });
});
