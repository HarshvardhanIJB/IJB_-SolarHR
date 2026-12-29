import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, gte, lte, sql } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  attendanceDailyRecords,
  employments,
  payrollRunPeople,
  attendanceDutyRequests,
  auditLog,
  companyChangeRequests,
  periodClosePeriods,
  periodCloseSnapshotPeople,
  periodCloseSnapshots,
  personOvertimeClasses,
  settlementEvents,
  settlementOvertimeOwed,
  settlements,
} from '@solarhr/db';
import { approveRequest, DEFAULT_OVERTIME_RULES, rejectRequest } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { recomputeForPeople, requestDuty } from '@solarhr/module-attendance';
import {
  addFormerEmployees,
  approveRun,
  cancelRun,
  createRun,
  getPersonSheet,
  getVariance,
  lockRun,
  listAdjustmentTypes,
  markReviewed,
  overtimeComparisons,
  previewPersonPay,
  priceClosedMonth,
  registerFormerPaymentCheck,
  registerPayrollInputSource,
  requestAdjustment,
  runChecks,
  queueCompute,
  recordPayment,
  releasableHolds,
  requestHold,
  runComputeSweep,
  selectRelease,
  sendForVerification as sendRun,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  closedOvertimeRegister,
  computePeriodOvertime,
  periodsFor,
  preCloseChecks,
} from '@solarhr/module-period-close';
import { addWorkedDay } from '@solarhr/module-period-close/testing';
import type { SettlementResult } from '@solarhr/payroll';
import {
  approveSettlement,
  cancelSettlement,
  chooseOvertime,
  settleOwedByAdjustment,
  owedFigure,
  getSettlement,
  getSettlementFigures,
  recomputeSettlement,
  sendForVerification,
  startSettlement,
  verifySettlement,
} from './index';
import { SEAL } from './constants';
import { sealJson, unsealJson } from './context';
import { settlementFindings } from './payroll';
import { statementData } from './statement';
import {
  addBank,
  as,
  at,
  closeAttendancePeriod,
  decide,
  lockAugust,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * Leavers with extra work in a month still open, whom HR settles now: each settlement goes ahead
 * without it and records it as owed, the leaving month's run leaves it out, every month's close
 * lists it, and a supplementary run after exit pays it once, held or not. One of them has a request
 * approved only after the settlement was; the other has one rejected then, and is owed nothing.
 * Invented team; every date fixed and the clocks pinned.
 */

const gate = await databaseTestGate();
const WORK_DAY = '2026-09-10';
// Asked for the day after it was worked, so two people decide; undecided when the settlements are.
const LATE_DAY = '2026-09-16';
const AUGUST_MONTH = '2026-08-26:2026-09-25';

describe.skipIf(!gate.available)('overtime owed to a leaver (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;
  let chetanId: string;
  let ashaId: string;
  const ids = { chetan: '', asha: '' };
  const late = { chetan: '', asha: '' };
  type Leaver = keyof typeof ids;

  const view = (who: Leaver) => as(st, st.preparer, (s) => getSettlement(s, { id: ids[who] }));
  const owed = (who: Leaver) =>
    t.client.db
      .select()
      .from(settlementOvertimeOwed)
      .where(eq(settlementOvertimeOwed.settlementId, ids[who]));
  const ask = async (who: Leaver, workDate: string, on: string) =>
    (
      await as(st, st.employees[who], (s) =>
        requestDuty(
          s,
          { workDate, kind: 'overtime', plannedMinutes: 120, reason: 'Commissioning check' },
          { now: at(on) },
        ),
      )
    ).id;
  /** Whoever a request waits for decides it, until nobody does. */
  const decideDuty = async (entityId: string, on: string, accept = true) => {
    const actors = [...Object.values(st.team.managers), st.team.hr, st.team.admin, st.approver];
    for (let step = 0; step < 3; step += 1) {
      const [waiting] = await t.client.db
        .select({ approver: approvalAssignments.approverId, id: approvalRequests.id })
        .from(approvalRequests)
        .innerJoin(approvalAssignments, eq(approvalAssignments.requestId, approvalRequests.id))
        .where(
          and(
            eq(approvalRequests.orgId, t.orgId),
            eq(approvalRequests.entityId, entityId),
            eq(approvalRequests.status, 'pending'),
            eq(approvalAssignments.status, 'pending'),
          ),
        );
      if (!waiting) return;
      const actor = actors.find((a) => a.userId === waiting.approver)!;
      await as(st, actor, (s) =>
        accept
          ? approveRequest(s, waiting.id, { comment: null }, { now: at(on) })
          : rejectRequest(s, waiting.id, { comment: 'Not worked.' }, { now: at(on) }),
      );
    }
  };
  const settleNow = async (who: Leaver) => {
    const s1 = ids[who];
    await as(st, st.preparer, (s) => chooseOvertime(s, { id: s1, choice: 'settle_now' }));
  };
  /** What has been audited of a settlement's owed records, in the order done. */
  const audited = async (entityId: string) =>
    (
      await t.client.db
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(eq(auditLog.entityId, entityId))
        .orderBy(asc(auditLog.seq))
    )
      .map((r) => r.action)
      .filter((action) => action.startsWith('settlements.overtime_owed.'))
      .map((action) => action.slice('settlements.overtime_owed.'.length));
  /** The pay floor switched on or off from the leaving month (two people, as the product has it). */
  const floor = async (on: boolean) => {
    const [chosen] = await t.client.db
      .insert(companyChangeRequests)
      .values({
        orgId: t.orgId,
        subject: 'setting',
        kind: 'update',
        label: 'Overtime rules',
        payload: { overtimeRules: { ...DEFAULT_OVERTIME_RULES, statutoryFloor: on } },
        effectiveOn: '2026-08-26',
        createdBy: t.userId('admin'),
      })
      .returning({ id: companyChangeRequests.id });
    await t.client.db
      .update(companyChangeRequests)
      .set({ status: 'approved', decidedAt: new Date(), decidedBy: t.userId('hradmin') })
      .where(eq(companyChangeRequests.id, chosen!.id));
  };
  const findingOf = async (personId: string) =>
    (await as(st, st.preparer, (s) => settlementFindings(s, [personId]))).get(personId);
  /**
   * An approved settlement as though its figures were these. Test data only: they do not change in
   * the product. Returns how to put the real ones back.
   */
  const withTotals = async (id: string, totals: { payable: bigint; recoverable: bigint }) => {
    const [kept] = await t.client.db
      .select({ resultEnc: settlements.resultEnc })
      .from(settlements)
      .where(eq(settlements.id, id));
    const result = await as(st, st.preparer, (s) =>
      unsealJson<SettlementResult>(s, SEAL.result, kept!.resultEnc!),
    );
    const put = (resultEnc: string) =>
      t.client.db.transaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx.update(settlements).set({ resultEnc }).where(eq(settlements.id, id));
      });
    await put(
      await as(st, st.preparer, (s) =>
        sealJson(s, SEAL.result, { ...result, totals: { ...result.totals, ...totals } }),
      ),
    );
    return () => put(kept!.resultEnc!);
  };
  const agree = async (who: Leaver) => {
    const id = ids[who];
    await as(st, st.preparer, (s) => sendForVerification(s, { id }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id }));
    await as(st, st.approver, (s) => approveSettlement(s, { id }));
  };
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

  /** Whom the invented bonus source pays after exit, while a test sets one. */
  let bonusFor = '';

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    registerPayrollInputSource({
      key: 'test_bonus',
      label: 'Test bonus',
      load: async (_s, { people }) =>
        new Map(
          people
            .filter((p) => p.afterExit && p.personId === bonusFor)
            .map((p) => [
              p.personId,
              [
                {
                  code: 'bonus',
                  label: 'Statutory bonus (test)',
                  kind: 'earning' as const,
                  amount: 3_000_000n,
                  category: 'statutory_bonus',
                  taxable: true,
                },
              ],
            ]),
        ),
    });
    st = await startStory(t, { prefix: 'OTO' });
    await lockAugust(st);
    chetanId = st.team.fx.persons.chetan;
    ashaId = st.team.fx.persons.asha;
    await t.client.db.insert(personOvertimeClasses).values(
      [chetanId, ashaId].map((personId) => ({
        orgId: t.orgId,
        personId,
        overtimeClass: 'eligible' as const,
        effectiveFrom: '2026-08-26',
        reason: 'Duties checked.',
        status: 'approved' as const,
        decidedAt: new Date('2026-08-20T00:00:00Z'),
        decidedBy: t.userId('admin'),
      })),
    );
    pinAllClocks(at('2026-09-09'));
    await decideDuty(await ask('chetan', WORK_DAY, '2026-09-09'), '2026-09-09');
    pinAllClocks(at('2026-09-17'));
    for (const who of ['chetan', 'asha'] as const)
      late[who] = await ask(who, LATE_DAY, '2026-09-17');
    pinAllClocks(at('2026-09-20'));
    for (const [who, personId] of [
      ['chetan', chetanId],
      ['asha', ashaId],
    ] as const) {
      const row = await as(st, st.preparer, (s) =>
        startSettlement(
          s,
          {
            personId,
            lastWorkingDay: '2026-09-18',
            reason: 'resignation',
            noticeServedDays: 30,
            noticeRequiredDays: 30,
          },
          { now: at('2026-09-20') },
        ),
      );
      ids[who] = row.id;
    }
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await t?.drop();
  });

  it('waits until HR chooses, and settles now when they say so', async () => {
    const open = `OVERTIME_MONTH_OPEN:${AUGUST_MONTH}`;
    const undecided = `OVERTIME_REQUEST_PENDING:${LATE_DAY}`;
    expect((await view('chetan')).problems).toEqual(expect.arrayContaining([open, undecided]));
    await as(st, st.preparer, (s) => chooseOvertime(s, { id: ids.chetan, choice: 'close_first' }));
    expect((await view('chetan')).problems).toContain(open);
    await expect(
      as(st, st.preparer, (s) => sendForVerification(s, { id: ids.chetan })),
    ).rejects.toThrow();
    await settleNow('chetan');
    const chosen = await view('chetan');
    expect(chosen.problems).toEqual([]);
    expect(chosen.warnings).toEqual(
      expect.arrayContaining([
        `OVERTIME_OWED_AFTER_EXIT:${AUGUST_MONTH}:120:1`,
        `OVERTIME_UNDECIDED:${LATE_DAY}`,
      ]),
    );
    expect(await owed('chetan')).toMatchObject([
      { periodFrom: '2026-08-26', minutes: 120, days: 1, paidRunId: null },
    ]);
  });

  it('records the month of a day still undecided, with nothing approved in it', async () => {
    expect((await view('asha')).problems).toContain(`OVERTIME_REQUEST_PENDING:${LATE_DAY}`);
    await settleNow('asha');
    expect((await view('asha')).warnings).toContain(`OVERTIME_OWED_AFTER_EXIT:${AUGUST_MONTH}:0:0`);
    expect(await owed('asha')).toMatchObject([
      { periodFrom: '2026-08-26', minutes: 0, days: 0, paidRunId: null },
    ]);
    await agree('chetan');
    await agree('asha');
    // Decided only now: one approved by both, one rejected.
    await decideDuty(late.chetan, '2026-09-21');
    await decideDuty(late.asha, '2026-09-21', false);
  });

  it('asks HR about a week’s extra that is all a month holds, and states it', async () => {
    pinAllClocks(at('2026-09-20'));
    await floor(true);
    const balaId = st.team.fx.persons.bala;
    await t.client.db.insert(personOvertimeClasses).values({
      orgId: t.orgId,
      personId: balaId,
      overtimeClass: 'eligible',
      effectiveFrom: '2026-08-01',
      reason: 'Duties checked.',
      status: 'approved',
      decidedAt: new Date('2026-07-30T00:00:00Z'),
      decidedBy: t.userId('admin'),
    });
    const approvedFor = (workDate: string) =>
      t.client.db.insert(attendanceDutyRequests).values({
        orgId: t.orgId,
        personId: balaId,
        workDate,
        kind: 'overtime',
        plannedMinutes: 120,
        reason: 'Commissioning check',
        status: 'approved',
        consentAt: new Date('2026-08-20T00:00:00Z'),
        decidedAt: new Date('2026-08-20T00:00:00Z'),
      });
    // Tuesday 25 August, the last day of the August month, already closed and paid: its week ends
    // on Saturday the 29th, in the month the settlement reads.
    await approvedFor('2026-08-25');
    const { id } = await as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId: balaId,
          lastWorkingDay: '2026-09-18',
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 30,
        },
        { now: at('2026-09-20') },
      ),
    );
    const now = () => as(st, st.preparer, (s) => getSettlement(s, { id }));
    const rows = () =>
      t.client.db
        .select()
        .from(settlementOvertimeOwed)
        .where(eq(settlementOvertimeOwed.settlementId, id));
    expect((await now()).problems).toContain(`OVERTIME_MONTH_OPEN:${AUGUST_MONTH}`);
    await expect(as(st, st.preparer, (s) => sendForVerification(s, { id }))).rejects.toThrow();
    await as(st, st.preparer, (s) => chooseOvertime(s, { id, choice: 'settle_now' }));
    expect((await now()).warnings).toContain(`OVERTIME_OWED_AFTER_EXIT:${AUGUST_MONTH}:0:0`);
    const { result } = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id, reason: 'Overtime test check' }),
    );
    const [row] = await t.client.db.select().from(settlements).where(eq(settlements.id, id));
    const statement = await as(st, st.preparer, (s) => statementData(s, row!, result!));
    expect(statement.notes.join(' ')).toMatch(/Extra hours that may fall in the attendance month/);
    const after = await as(st, st.preparer, (s) =>
      statementData(s, { ...row!, reason: 'death' }, result!),
    );
    expect(after.notes.join(' ')).toMatch(/Payroll pays nothing after a death/);
    expect(await audited(id)).toEqual(['recorded']);

    // Something approved in the month itself: what is owed is replaced, and said so.
    await approvedFor('2026-09-15');
    await as(st, st.preparer, (s) => recomputeSettlement(s, { id }));
    expect(await rows()).toMatchObject([{ minutes: 120, days: 1 }]);
    expect(await audited(id)).toEqual(['recorded', 'replaced']);

    await as(st, st.preparer, (s) =>
      cancelSettlement(s, { id, reason: 'Opened in error (test).' }),
    );
    expect(await rows()).toEqual([]);
    expect(await audited(id)).toEqual(['recorded', 'replaced', 'removed']);
    await floor(false);
  });

  it('keeps the block where money is due and all that is owed is an empty month', async () => {
    // Asha owes money and has a month on record with nothing approved in it: nothing lifts.
    const restore = await withTotals(ids.asha, { payable: 0n, recoverable: 500_000n });
    const found = await findingOf(ashaId);
    expect(found?.reason).toBe('settlement_unpaid');
    expect(found?.only).toBeUndefined();
    await restore();
  });

  it('holds the close until the owed overtime is worked out', async () => {
    const now = at('2026-09-28');
    pinAllClocks(now);
    await addWorkedDay(t.client.db, t.orgId, chetanId, WORK_DAY, '09:00', '20:00');
    await as(st, st.team.hr, (s) =>
      recomputeForPeople(s, { personIds: [chetanId], from: WORK_DAY, to: WORK_DAY }, { now }),
    );
    const [period] = await as(st, st.team.hr, (s) =>
      periodsFor(s, {
        legalEntityId: st.team.fx.entityId,
        from: '2026-08-26',
        to: '2026-08-26',
      }),
    );
    const checks = await as(st, st.team.hr, (s) =>
      preCloseChecks(s, { periodId: period!.id }, { now }),
    );
    expect(checks.checks.find((c) => c.key === 'overtime_uncomputed')).toMatchObject({
      blocking: true,
      items: [expect.objectContaining({ personId: chetanId, date: WORK_DAY })],
    });
    const held = async () =>
      (
        await as(st, st.team.hr, (s) => preCloseChecks(s, { periodId: period!.id }, { now }))
      ).checks.find((c) => c.key === 'overtime_uncomputed')?.items;
    // Worked out with that day in it, nothing waits; another approved day worked afterwards does.
    await as(st, st.team.hr, (s) => computePeriodOvertime(s, { periodId: period!.id }, { now }));
    expect(await held()).toBeUndefined();
    await addWorkedDay(t.client.db, t.orgId, chetanId, LATE_DAY, '09:00', '20:00');
    await as(st, st.team.hr, (s) =>
      recomputeForPeople(s, { personIds: [chetanId], from: LATE_DAY, to: LATE_DAY }, { now }),
    );
    expect(await held()).toMatchObject([{ personId: chetanId, date: LATE_DAY }]);
    // Looking at the checks wrote each day of the month down as it then stood, with no punches yet.
    // The next test punches the month by hand, which recomputes nothing: cleared, to be worked out.
    await t.client.db
      .delete(attendanceDailyRecords)
      .where(
        and(
          gte(attendanceDailyRecords.workDate, '2026-08-26'),
          lte(attendanceDailyRecords.workDate, '2026-09-25'),
        ),
      );
  });

  it('keeps it out of the leaving month’s run, which pays the settlement as approved', async () => {
    pinAllClocks(at('2026-09-28'));
    st.periods.sep = await closeAttendancePeriod(st.t, st.team, {
      from: '2026-08-26',
      to: '2026-09-25',
      now: at('2026-09-28'),
      overtime: [
        { person: 'chetan', date: WORK_DAY, out: '20:00' },
        { person: 'chetan', date: LATE_DAY, out: '20:00' },
      ],
    });
    const [kept] = await t.client.db
      .select({ minutes: periodCloseSnapshotPeople.overtimeMinutes })
      .from(periodCloseSnapshotPeople)
      .where(
        and(
          eq(periodCloseSnapshotPeople.personId, chetanId),
          eq(periodCloseSnapshotPeople.periodId, st.periods.sep),
        ),
      );
    // Both days, the one approved after the settlement too.
    expect(kept!.minutes).toBe(240);
    // The rejected one's month closed with nothing to pay: not listed, but the empty row stays
    // while the month can still be reopened and a late request approved.
    expect(await owed('asha')).toMatchObject([{ minutes: 0, paidRunId: null }]);
    expect(await listed(st.periods.sep, at('2026-09-28'))).toBe(1);
    // With no wage to work it from, the closed month prices at nothing: never taken as paid.
    const unpriced = await as(st, st.preparer, (s) =>
      priceClosedMonth(s, {
        personId: chetanId,
        legalEntityId: st.team.fx.entityId,
        periodFrom: '2026-08-26',
        payDate: '2026-09-28',
        wages: { ordinary: 0n, code: 0n, state: 'MH' },
      }),
    );
    expect((unpriced?.overtime ?? 0n) + (unpriced?.holiday ?? 0n)).toBe(0n);
    // With the month closed, what is owed prices above nothing; but tax has not seen the last
    // salary, so a settlement with nothing left to pay lets nothing past yet.
    const early = await withTotals(ids.chetan, { payable: 0n, recoverable: 500_000n });
    expect((await findingOf(chetanId))?.only).toBeUndefined();
    await early();
    // An end date corrected after approval: the month is still left out, by the job and not the date.
    const [settlement] = await t.client.db
      .select({ employmentId: settlements.employmentId })
      .from(settlements)
      .where(eq(settlements.id, ids.chetan));
    const ends = (endDate: string) =>
      t.client.db
        .update(employments)
        .set({ endDate })
        .where(eq(employments.id, settlement!.employmentId));
    await ends('2026-09-17');
    const preview = await as(st, st.preparer, (s) =>
      previewPersonPay(s, {
        payGroupId: st.team.payGroupId,
        month: '2026-09',
        personId: chetanId,
      }),
    );
    expect(preview.input!.oneOffEarnings.filter((e) => e.code.startsWith('ot.'))).toEqual([]);
    await ends('2026-09-18');
    await addBank(st, 'dev', 7, 31);
    const run = await as(st, st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    await toLocked(run.id, at('2026-09-28'));
    expect(await linesOf(run.id)).toEqual([]);
    // The locked run has read the month: nothing can arrive for it now, and the empty row is gone.
    expect(await owed('asha')).toEqual([]);
    expect(await audited(ids.asha)).toEqual(['recorded', 'removed']);
    // Carried by a locked run, its payment not yet recorded: owed work alone may go past it, and
    // says whether money is due.
    for (const recoverable of [0n, 500_000n]) {
      const restore = await withTotals(ids.chetan, { payable: 0n, recoverable });
      expect(await findingOf(chetanId)).toMatchObject({
        reason: 'settlement_unpaid',
        only: ['overtime_owed'],
        moneyDue: recoverable > 0n,
      });
      await restore();
    }
    // The month's register and comparison say where the money goes.
    const register = await as(st, st.team.hr, (s) =>
      closedOvertimeRegister(s, { periodId: st.periods.sep! }, { now: at('2026-09-28') }),
    );
    expect(
      register.lines.filter((l) => l.personId === chetanId).every((l) => l.paidAfterExit),
    ).toBe(true);
    const compared = await as(st, st.preparer, (s) =>
      overtimeComparisons(s, { periodId: st.periods.sep! }),
    );
    expect(compared.paidAfterExit).toContain(st.team.fx.names.chetan);
    await as(st, st.verifier, (s) =>
      recordPayment(
        s,
        { runId: run.id, paidOn: '2026-09-28', bankReference: 'FNF-TEST-003' },
        { now: at('2026-09-28') },
      ),
    );
    expect((await view('chetan')).status).toBe('paid');
    expect(await owed('chetan')).toMatchObject([{ paidRunId: null }]);
  });

  it('pays it after exit once, though that payment is held and released', async () => {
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
    const supplementary = async (label: string) =>
      (
        await as(st, st.preparer, (s) =>
          createRun(s, {
            payGroupId: st.team.payGroupId,
            kind: 'supplementary',
            month: '2026-10',
            label,
            payDate: '2026-10-28',
          }),
        )
      ).id;
    // Taken on again after leaving, and gone again: never paid by a run, and closed by hand.
    const [old] = await t.client.db
      .select()
      .from(employments)
      .where(eq(employments.personId, chetanId));
    const [newJob] = await t.client.db
      .insert(employments)
      .values({ ...old!, id: undefined, startDate: '2026-09-25', endDate: '2026-09-30' })
      .returning({ id: employments.id });
    const rehiredRun = await supplementary('Taken on again');
    await as(st, st.preparer, (s) =>
      addFormerEmployees(s, { runId: rehiredRun, personIds: [chetanId] }),
    );
    await as(st, st.preparer, (s) => queueCompute(s, { runId: rehiredRun }, { now }));
    expect((await runComputeSweep(t.client.db, { now })).failed).toBe(0);
    expect(await linesOf(rehiredRun)).toEqual([]);
    await as(st, st.preparer, (s) => cancelRun(s, { runId: rehiredRun }));
    const listedKinds = async () =>
      (
        await as(st, st.team.hr, (s) => preCloseChecks(s, { periodId: st.periods.oct! }, { now }))
      ).checks
        .find((c) => c.key === 'leaver_extra_owed')
        ?.items.map((i) => i.kind);
    expect(await listedKinds()).toEqual(['leaver_rehired_owed']);
    const [open] = (await view('chetan')).owedToSettle;
    expect(open).toMatchObject({ kind: 'rehired', closed: true, minutes: 240 });
    // Closed by a fourth person: the story's approver approved this settlement.
    const closer = st.team.hr;
    const settle = (who: typeof st.preparer = closer, owedId = open!.id, when = now) =>
      as(st, who, (s) =>
        settleOwedByAdjustment(
          s,
          {
            id: ids.chetan,
            owedId,
            note: 'Added to the September adjustment.',
            reference: 'September 2026 run',
          },
          { now: when },
        ),
      );
    const figure = (owedId = open!.id) =>
      as(st, closer, (s) => owedFigure(s, { id: ids.chetan, owedId }, { now }));
    // While the month is not closed nobody knows the amount: it cannot be closed by hand.
    const august = eq(periodClosePeriods.id, st.periods.sep!);
    await t.client.db.update(periodClosePeriods).set({ status: 'reopened' }).where(august);
    expect((await view('chetan')).owedToSettle).toMatchObject([{ closed: false, minutes: 0 }]);
    await expect(settle()).rejects.toThrow(/owedMonthOpen/);
    await expect(figure()).rejects.toThrow(/owedMonthOpen/);
    await t.client.db.update(periodClosePeriods).set({ status: 'closed' }).where(august);
    // Taken on again after the month: the register and the comparison say who settles it.
    const startsOn = (startDate: string) =>
      t.client.db.update(employments).set({ startDate }).where(eq(employments.id, newJob!.id));
    await startsOn('2026-09-26');
    const register = await as(st, st.team.hr, (s) =>
      closedOvertimeRegister(s, { periodId: st.periods.sep! }, { now }),
    );
    expect(
      register.lines
        .filter((l) => l.personId === chetanId)
        .map((l) => [l.paidAfterExit, l.adjustment]),
    ).toContainEqual([false, 'owed']);
    const compared = await as(st, st.preparer, (s) =>
      overtimeComparisons(s, { periodId: st.periods.sep! }),
    );
    expect(compared.byAdjustment).toContain(st.team.fx.names.chetan);
    expect(compared.paidAfterExit).not.toContain(st.team.fx.names.chetan);
    await startsOn('2026-09-25');
    expect(BigInt((await figure()).amount!) > 0n).toBe(true);
    // Never by whoever prepared, checked or approved the settlement.
    for (const acted of [st.preparer, st.verifier, st.approver])
      await expect(settle(acted)).rejects.toThrow();
    await settle();
    expect(await listedKinds()).toBeUndefined();
    // It shows as settled by adjustment wherever it showed: the trail, the warnings, the statement
    // and the register, never as paid after exit.
    const settled = await view('chetan');
    expect(settled.trail.at(-1)).toMatchObject({ action: 'overtime_settled_by_adjustment' });
    expect(settled.trail.at(-1)!.comment).toContain('September 2026 run');
    expect(settled.trail.at(-1)!.comment).toContain('4 hours of overtime');
    const [entry] = await t.client.db
      .select({ amountEnc: settlementEvents.amountEnc })
      .from(settlementEvents)
      .where(eq(settlementEvents.action, 'overtime_settled_by_adjustment'));
    expect(entry!.amountEnc).toBeTruthy();
    // The history gives the hours to whoever opens the settlement; the amount is with the figures.
    expect(settled.trail.at(-1)!.comment).not.toContain('₹');
    expect(settled.warnings).toContain('OVERTIME_SETTLED_BY_ADJUSTMENT:2026-08-26:2026-09-25');
    expect(settled.warnings.join(' ')).not.toContain('OVERTIME_OWED_AFTER_EXIT:2026-08-26');
    const { result: figures } = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: ids.chetan, reason: 'Overtime test check' }),
    );
    const closedAmounts = (
      await as(st, st.preparer, (s) =>
        getSettlementFigures(s, { id: ids.chetan, reason: 'Overtime test check' }),
      )
    ).handClosed;
    expect(closedAmounts).toHaveLength(1);
    expect(BigInt(closedAmounts[0]!.amount!) > 0n).toBe(true);
    const [settlementRow] = await t.client.db
      .select()
      .from(settlements)
      .where(eq(settlements.id, ids.chetan));
    const drawn = await as(st, st.preparer, (s) => statementData(s, settlementRow!, figures!));
    expect(drawn.notes.join(' ')).toContain('was settled by adjustment (September 2026 run)');
    expect(drawn.notes.join(' ')).not.toContain('paid after your last day');
    const closedRegister = await as(st, st.team.hr, (s) =>
      closedOvertimeRegister(s, { periodId: st.periods.sep! }, { now }),
    );
    expect(
      closedRegister.lines
        .filter((l) => l.personId === chetanId)
        .map((l) => [l.paidAfterExit, l.adjustment]),
    ).toContainEqual([false, 'settled']);
    expect((await view('chetan')).owedToSettle).toEqual([]);
    expect(await audited(ids.chetan)).toEqual(['recorded', 'amount_read', 'settled_by_adjustment']);
    // Test data only, to go on: the new job and the closing are taken back.
    await t.client.db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.delete(employments).where(eq(employments.id, newJob!.id));
      await tx
        .update(settlementOvertimeOwed)
        .set({ paidAt: null, adjustedAt: null, adjustmentRef: null })
        .where(eq(settlementOvertimeOwed.settlementId, ids.chetan));
    });

    const after = await supplementary('Owed on leaving');
    // As though Chetan's settlement had nothing to pay and money due: owed work only, and said so.
    const lift = registerFormerPaymentCheck(
      'test-owed-only',
      async () =>
        new Map([
          [
            chetanId,
            {
              reason: 'settlement_unpaid' as const,
              told: true,
              only: ['overtime_owed'],
              moneyDue: true,
            },
          ],
        ]),
    );
    await as(st, st.preparer, (s) =>
      addFormerEmployees(s, { runId: after, personIds: [chetanId] }),
    );
    await as(st, st.preparer, (s) => queueCompute(s, { runId: after }, { now }));
    expect((await runComputeSweep(t.client.db, { now })).failed).toBe(0);
    const hold = await as(st, st.preparer, (s) =>
      requestHold(s, { runId: after, personId: chetanId, reason: 'Bank details being checked.' }),
    );
    await decide(st, st.approver, 'payroll.hold', hold.id);
    const inRun = await as(st, st.preparer, (s) => runChecks(s, { runId: after }));
    expect(inRun.checks.find((c) => c.key === 'after_exit_money_due')).toMatchObject({
      severity: 'warning',
      items: [expect.objectContaining({ personId: chetanId })],
    });
    await toLocked(after, now);
    expect(await linesOf(after)).toEqual(['Overtime, owed on leaving']);
    // Held, not paid yet: but the money is this run's, and no other run takes it.
    expect(await owed('chetan')).toMatchObject([{ paidRunId: after }]);

    const release = await supplementary('Release');
    const held = await as(st, st.preparer, (s) =>
      releasableHolds(s, { payGroupId: st.team.payGroupId }),
    );
    await as(st, st.preparer, (s) =>
      selectRelease(s, { runId: release, holdId: held.find((h) => h.id === hold.id)!.id }),
    );
    await toLocked(release, now);

    const again = await supplementary('Nothing left');
    await as(st, st.preparer, (s) =>
      addFormerEmployees(s, { runId: again, personIds: [chetanId] }),
    );
    // Anything else for them on top of the owed work is refused with the settlement's reason: a
    // bonus from another source first, then an adjustment.
    const issuesOf = async () => {
      await as(st, st.preparer, (s) => queueCompute(s, { runId: again }, { now }));
      expect((await runComputeSweep(t.client.db, { now })).failed).toBe(0);
      const [found] = await t.client.db
        .select({ issues: payrollRunPeople.issueCodes, result: payrollRunPeople.resultEnc })
        .from(payrollRunPeople)
        .where(and(eq(payrollRunPeople.runId, again), eq(payrollRunPeople.personId, chetanId)));
      return found!;
    };
    bonusFor = chetanId;
    expect((await issuesOf()).issues).toContain('SETTLEMENT_UNPAID');
    bonusFor = '';
    const [award] = (await as(st, st.preparer, (s) => listAdjustmentTypes(s))).filter(
      (x) => x.key === 'spot_award',
    );
    const extra = await as(st, st.preparer, (s) =>
      requestAdjustment(s, {
        runId: again,
        personId: chetanId,
        typeId: award!.id,
        amount: '3000000',
        reason: 'A one-off that must not pass.',
      }),
    );
    await decide(st, st.approver, 'payroll.adjustment', extra.id);
    const blocked = await issuesOf();
    expect(blocked.issues).toContain('SETTLEMENT_UNPAID');
    // Refused whole: nothing is worked out for them at all.
    expect(blocked.result).toBeNull();
    lift();
    expect(await owed('chetan')).toMatchObject([{ paidRunId: after }]);
    expect(await listed(st.periods.oct, now)).toBe(0);
    expect(await audited(ids.chetan)).toEqual([
      'recorded',
      'amount_read',
      'settled_by_adjustment',
      'paid',
    ]);

    // The month closed again with an hour more than was paid. A run that has read a month keeps it
    // from being reopened in the product, so the second close is written here.
    const septemberRow = eq(periodClosePeriods.id, st.periods.sep!);
    const [period] = await t.client.db.select().from(periodClosePeriods).where(septemberRow);
    const [snapshot] = await t.client.db
      .select()
      .from(periodCloseSnapshots)
      .where(
        and(
          eq(periodCloseSnapshots.periodId, period!.id),
          eq(periodCloseSnapshots.version, period!.currentVersion),
        ),
      );
    const people = await t.client.db
      .select()
      .from(periodCloseSnapshotPeople)
      .where(eq(periodCloseSnapshotPeople.snapshotId, snapshot!.id));
    const [next] = await t.client.db
      .insert(periodCloseSnapshots)
      .values({
        ...snapshot!,
        id: undefined,
        createdAt: undefined,
        version: period!.currentVersion + 1,
      })
      .returning({ id: periodCloseSnapshots.id });
    await t.client.db.insert(periodCloseSnapshotPeople).values(
      people.map((p) => ({
        ...p,
        id: undefined,
        snapshotId: next!.id,
        overtimeMinutes: p.personId === chetanId ? p.overtimeMinutes + 60 : p.overtimeMinutes,
      })),
    );
    await t.client.db
      .update(periodClosePeriods)
      .set({ currentVersion: period!.currentVersion + 1 })
      .where(septemberRow);
    const checks = await as(st, st.team.hr, (s) =>
      preCloseChecks(s, { periodId: st.periods.oct! }, { now }),
    );
    expect(checks.checks.find((c) => c.key === 'leaver_extra_owed')?.items).toMatchObject([
      { personId: chetanId, kind: 'leaver_owed_difference' },
    ]);
    // HR settles the difference by hand, with its figure; then no list shows it again.
    const [more] = (await view('chetan')).owedToSettle;
    expect(more).toMatchObject({ kind: 'difference', closed: true, minutes: 60, days: 0 });
    expect(BigInt((await figure(more!.id)).amount!) > 0n).toBe(true);
    // Later than both the lock and the second close (the database's own clock).
    const later = new Date(Math.max(Date.now(), now.getTime()) + 3_600_000);
    await settle(closer, more!.id, later);
    expect((await view('chetan')).owedToSettle).toEqual([]);
    expect(await listed(st.periods.oct!, now)).toBe(0);
    expect((await audited(ids.chetan)).slice(-2)).toEqual(['amount_read', 'difference_settled']);
  });
});
