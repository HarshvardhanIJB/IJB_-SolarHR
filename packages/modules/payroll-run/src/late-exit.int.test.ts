import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  leaveLossOfPay,
  periodCloseSettings,
  type AbsenceCaseRow,
} from '@solarhr/db';
import { approveRequest, systemActor, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, reverseLossOfPay, setLeaveClockOverride } from '@solarhr/module-leave';
import { endEmployment, reopenEmployment } from '@solarhr/module-org';
import { payableDays, setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { SALARY_DAYS_WORKED } from './constants';
import { loadEnv, loadRun, timeFactsOf } from './gather';
import {
  addOneOffPeople,
  approveRun,
  createRun,
  getPersonSheet,
  getRun,
  getVariance,
  listAdjustmentTypes,
  listRunPeople,
  lockRun,
  markReviewed,
  owedOfCases,
  previewPersonPay,
  queueCompute,
  requestAdjustment,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from './index';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  workingDays,
  type PayrollTeam,
  type TeamKey,
} from './testing';

/*
 * Ordinary exits recorded after the attendance closed, with no absence case. September 2026 (30
 * days) reads the attendance of 26 August to 25 September, closed on the 28th with everyone still
 * employed; then HR records two exits. Invented people, figures worked by hand:
 *  - Asha: basic ₹30,000 a month; last working day 10 September; absent on every working day from the
 *    11th. Ten of 30 days: ₹10,000. (With the closed record's loss of pay taken as it stands: ₹0.)
 *  - Bala: last working day 18 September; absent on the 2nd and from the 21st. 18 days less the 2nd:
 *    17. The loss of pay of the 22nd is given back after the close, which must change nothing.
 *  - Chetan stays: basic ₹40,000, absent on the 21st: 29 of 30 days, ₹38,667, as always.
 *  - Dev leaves on 15 October, after the month: basic ₹25,000, absent on the 21st: ₹24,167, as always.
 * A second company closes by the calendar month, so that its attendance record and the pay month are
 * the same days.
 */

const gate = await databaseTestGate();
const at = (date: string) => new Date(zonedMs(date, '10:00', 'Asia/Kolkata'));
let clock = at('2026-09-28');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

const ASHA_LAST = '2026-09-10';
const BALA_LAST = '2026-09-18';

describe.skipIf(!gate.available)('exits recorded after the attendance closed (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let periodId: string;
  let runId: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const person = (key: TeamKey) => team.fx.persons[key];
  const sheet = (key: TeamKey) =>
    as(preparer, (s) => getPersonSheet(s, { runId, personId: person(key) }));
  const basic = (of: Awaited<ReturnType<typeof sheet>>) =>
    of.sections.flatMap((x) => x.lines).find((l) => l.label === 'Basic')?.amount;
  const compute = async (id: string) => {
    await as(preparer, (s) => queueCompute(s, { runId: id }, { now: clock }));
    expect((await runComputeSweep(t.client.db, { now: clock })).failed).toBe(0);
  };
  const stale = async () => (await as(preparer, (s) => getRun(s, { runId }))).stale.length > 0;
  const end = (of: PayrollTeam, key: TeamKey, endDate: string) =>
    as(of.hr, (s) => endEmployment(s, of.employments[key], { endDate, reason: 'Recorded late.' }));
  /** Takes a computed run through checking and approval to locked. */
  const lock = async (id: string) => {
    await as(preparer, (s) => sendForVerification(s, { runId: id }));
    const variance = await as(verifier, (s) => getVariance(s, { runId: id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId: id, personIds: flagged }));
    await as(verifier, (s) => verifyRun(s, { runId: id }));
    await as(team.reviewer, (s) => approveRun(s, { runId: id }));
    return as(preparer, (s) => lockRun(s, { runId: id }));
  };
  /** What an absence case would ask of the same person. */
  const owed = (of: PayrollTeam) => {
    const asked = {
      id: '00000000-0000-4000-8000-000000000001',
      personId: of.fx.persons.asha,
      employmentId: of.employments.asha,
      legalEntityId: of.fx.entityId,
      lastAttendedOn: ASHA_LAST,
      closedOn: null,
    } as AbsenceCaseRow;
    return as(systemActor(t.orgId), (s) => owedOfCases(s, [asked]));
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'LEX', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'LEX' });
    preparer = await (
      await createCompStaff(t, { name: 'Prema Preparer Demo-Exit', roleKey: 'payroll' })
    ).actor();
    verifier = await (
      await createCompStaff(t, { name: 'Vikram Verifier Demo-Exit', roleKey: 'payroll' })
    ).actor();
    periodId = await closeAttendancePeriod(t, team, {
      from: '2026-08-26',
      to: '2026-09-25',
      absences: [
        ...workingDays('2026-09-11', '2026-09-25').map((date) => ({
          person: 'asha' as const,
          date,
        })),
        { person: 'bala', date: '2026-09-02' },
        ...workingDays('2026-09-21', '2026-09-25').map((date) => ({
          person: 'bala' as const,
          date,
        })),
        { person: 'chetan', date: '2026-09-21' },
        { person: 'dev', date: '2026-09-21' },
      ],
      now: clock,
    });
    const [given] = await t.client.db
      .select({ id: leaveLossOfPay.id })
      .from(leaveLossOfPay)
      .where(
        and(
          eq(leaveLossOfPay.personId, person('bala')),
          eq(leaveLossOfPay.workDate, '2026-09-22'),
          eq(leaveLossOfPay.kind, 'entry'),
        ),
      );
    await as(team.hr, (s) =>
      reverseLossOfPay(s, { entryId: given!.id, reason: 'Recorded in error.' }, { now: clock }),
    );
    await end(team, 'asha', ASHA_LAST);
    await end(team, 'bala', BALA_LAST);
    await end(team, 'dev', '2026-10-15');
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    runId = run.id;
    await compute(runId);
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('starts from a close record that still counts the days after the last one', async () => {
    const { people } = await as(systemActor(t.orgId), (s) =>
      payableDays(s, { periodId, personIds: [person('asha')] }),
    );
    expect(people[0]).toMatchObject({ employedTo: '2026-09-25', leftInPeriod: false });
    // More loss of pay than the ten days of September she worked.
    expect(people[0]!.milli.lop).toBeGreaterThan(10_000);
  });

  it('pays the ten days worked in September: basic ₹10,000', async () => {
    const asha = await sheet('asha');
    expect(asha.time).toMatchObject({
      employedTo: ASHA_LAST,
      employedDays: '10',
      basisDays: '30',
      lopDays: '0',
      payableDays: '10',
    });
    expect(basic(asha)).toBe('1000000');
    expect(asha.issues.map((i) => i.code)).not.toContain('LOP_EXCEEDS_PAYABLE_DAYS');
  });

  it('gives a final settlement, which reads the same preview, the same days', async () => {
    const preview = await as(systemActor(t.orgId), (s) =>
      previewPersonPay(s, {
        payGroupId: team.payGroupId,
        month: '2026-09',
        personId: person('asha'),
      }),
    );
    expect(preview.input!.employment.exitDate).toBe(ASHA_LAST);
    expect(preview.input!.time.lopDays).toBe('0');
  });

  it('ends the record on the last day of the job being paid, not of another job of theirs', async () => {
    const lop = (exitDate: string | null) =>
      as(systemActor(t.orgId), async (s) => {
        const env = await loadEnv(s, await loadRun(s, runId), { withSnapshot: true });
        return (await timeFactsOf(s, env, { personId: person('asha'), exitDate })).time!.lopMilli;
      });
    expect(await lop(ASHA_LAST)).toBe(0);
    // A job that goes on, held beside one that ended, keeps its loss of pay.
    expect(await lop(null)).toBe(12_000);
  });

  it('keeps loss of pay of a day before the last one, whatever is given back later', async () => {
    expect((await sheet('bala')).time).toMatchObject({
      employedDays: '18',
      lopDays: '1',
      payableDays: '17',
    });
  });

  it('changes nothing for someone who stays, or who leaves after the month', async () => {
    for (const [key, amount] of [
      ['chetan', '3866700'],
      ['dev', '2416700'],
    ] as const) {
      const of = await sheet(key);
      expect(of.time).toMatchObject({ employedDays: '30', lopDays: '1', payableDays: '29' });
      expect(basic(of)).toBe(amount);
    }
  });

  it('says over which dates an absence is owed days, where the cycle is not the calendar month', async () => {
    // The attendance period's days, 26 August to 10 September: six and ten. The run pays the pay
    // month's, the ten: the list names its dates so that 16 beside 10 is no riddle.
    expect(await owed(team)).toEqual([
      expect.objectContaining({
        month: '2026-09-01',
        state: 'not_run',
        days: 16,
        from: '2026-08-26',
        to: ASHA_LAST,
        unknown: 0,
      }),
    ]);
    expect((await sheet('asha')).time).toMatchObject({ payableDays: '10' });
  });

  it('follows the last working day when it is withdrawn or corrected, and the run says it is stale', async () => {
    expect(await stale()).toBe(false);
    // Withdrawn: employed all month, and the twelve working days absent are loss of pay again.
    await as(team.hr, (s) =>
      reopenEmployment(s, team.employments.asha, {
        endDate: ASHA_LAST,
        endReason: 'Recorded late.',
      }),
    );
    expect(await stale()).toBe(true);
    await compute(runId);
    expect(await stale()).toBe(false);
    expect((await sheet('asha')).time).toMatchObject({ lopDays: '12', payableDays: '18' });
    expect(basic(await sheet('asha'))).toBe('1800000');
    // Corrected to the 15th: fifteen days less the 11th, 14th and 15th.
    await end(team, 'asha', '2026-09-15');
    expect(await stale()).toBe(true);
    await compute(runId);
    expect((await sheet('asha')).time).toMatchObject({ lopDays: '3', payableDays: '12' });
    expect(basic(await sheet('asha'))).toBe('1200000');
    // Corrected again, to the 8th.
    await end(team, 'asha', '2026-09-08');
    expect(await stale()).toBe(true);
    await compute(runId);
    expect((await sheet('asha')).time).toMatchObject({ lopDays: '0', payableDays: '8' });
    expect(basic(await sheet('asha'))).toBe('800000');
  });

  it('leaves a locked month as it is; a supplementary run pays what HR enters', async () => {
    expect((await lock(runId)).status).toBe('locked');
    const extra = await as(preparer, (s) =>
      createRun(s, {
        payGroupId: team.payGroupId,
        kind: 'supplementary',
        month: '2026-09',
        label: 'Days worked, not paid',
        payDate: '2026-09-30',
      }),
    );
    // Someone the month's run already has a row for is never taken in again by itself.
    expect(await as(preparer, (s) => listRunPeople(s, { runId: extra.id }))).toEqual([]);
    const personIds = [person('asha')];
    expect(await as(preparer, (s) => addOneOffPeople(s, { runId: extra.id, personIds }))).toBe(1);
    const type = (await as(preparer, (s) => listAdjustmentTypes(s))).find(
      (x) => x.key === SALARY_DAYS_WORKED.key,
    )!;
    const entered = await as(preparer, (s) =>
      requestAdjustment(s, {
        runId: extra.id,
        personId: person('asha'),
        typeId: type.id,
        amount: '1000000',
        reason: 'Ten days worked in September, not paid.',
      }),
    );
    const [request] = await t.client.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entered.id));
    await as(team.reviewer, (s) =>
      approveRequest(s, request!.id, { comment: null }, { now: clock }),
    );
    await compute(extra.id);
    const paid = await as(preparer, (s) =>
      getPersonSheet(s, { runId: extra.id, personId: person('asha') }),
    );
    // ₹10,000 before deductions, and no salary a second time.
    expect(paid.totals.gross).toBe('1000000');
    const lines = paid.sections.flatMap((x) => x.lines);
    // Named and treated as the salary it is: provident fund at 12 %, ₹1,200.
    expect(lines.find((l) => l.code.startsWith('oneoff.'))).toMatchObject({
      label: 'Salary for days worked',
      amount: '1000000',
      taxable: true,
    });
    expect(lines.find((l) => l.code === 'pf.employee')?.amount).toBe('120000');
    expect((await lock(extra.id)).status).toBe('locked');
  });

  it('gives the run and the owed list the same ten days, where the attendance is the calendar month', async () => {
    clock = at('2026-10-01');
    const other = await createPayrollTeam(t, { prefix: 'KEY', joinerStart: '2026-08-10' });
    await t.client.db
      .update(periodCloseSettings)
      .set({ startDay: 1, effectiveFrom: '2026-01-01' })
      .where(eq(periodCloseSettings.legalEntityId, other.fx.entityId));
    await closeAttendancePeriod(t, other, {
      from: '2026-09-01',
      to: '2026-09-30',
      absences: workingDays('2026-09-11', '2026-09-30').map((date) => ({
        person: 'asha' as const,
        date,
      })),
      now: clock,
    });
    await end(other, 'asha', ASHA_LAST);
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: other.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    await compute(run.id);
    const paid = await as(preparer, (s) =>
      getPersonSheet(s, { runId: run.id, personId: other.fx.persons.asha }),
    );
    expect(paid.time).toMatchObject({ payableDays: '10', lopDays: '0' });
    expect(basic(paid)).toBe('1000000');
    expect(await owed(other)).toEqual([
      expect.objectContaining({
        month: '2026-09-01',
        state: 'not_run',
        days: 10,
        from: '2026-09-01',
        to: ASHA_LAST,
        unknown: 0,
      }),
    ]);
  }, 300_000);
});
