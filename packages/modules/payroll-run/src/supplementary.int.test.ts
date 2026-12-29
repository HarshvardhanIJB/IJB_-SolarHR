import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { approvalRequests } from '@solarhr/db';
import { eq } from '@solarhr/db/orm';
import { setPayrollRunClockOverride } from './clock';
import { SALARY_DAYS_WORKED } from './constants';
import {
  addOneOffPeople,
  approveRun,
  createRun,
  excludePerson,
  getPersonSheet,
  getVariance,
  includePerson,
  listAdjustmentTypes,
  listRunPeople,
  lockRun,
  markReviewed,
  monthsStillUnpaid,
  paidDaysFor,
  queueCompute,
  requestAdjustment,
  runChecks,
  runComputeSweep,
  sendForVerification,
  verifyRun,
} from './index';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from './testing';

/*
 * HR leaves two people out of August's regular run. A supplementary run of August lists them as left
 * out, with why, and pays only the one HR includes; the other is listed again the next time.
 */

const gate = await databaseTestGate();
const clock = new Date(zonedMs('2026-09-28', '10:00', 'Asia/Kolkata'));
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

describe.skipIf(!gate.available)('who a supplementary run pays (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);

  const open = async (kind: 'regular' | 'supplementary', label?: string) =>
    (
      await as(preparer, (s) =>
        createRun(s, {
          payGroupId: team.payGroupId,
          kind,
          month: '2026-08',
          ...(label ? { label } : {}),
        }),
      )
    ).id;

  const rows = async (runId: string) =>
    (await as(preparer, (s) => listRunPeople(s, { runId }))).map((r) => ({
      personId: r.personId,
      state: r.state,
      reason: r.reason,
      net: r.net,
    }));

  async function finish(runId: string): Promise<void> {
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    await as(preparer, (s) => sendForVerification(s, { runId }));
    const variance = await as(verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    await as(verifier, (s) => verifyRun(s, { runId }));
    await as(team.reviewer, (s) => approveRun(s, { runId }));
    await as(preparer, (s) => lockRun(s, { runId }));
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WSU', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WSU' });
    const staff = (name: string) =>
      createCompStaff(t, { name, roleKey: 'payroll' }).then((x) => x.actor());
    preparer = await staff('Prita Preparer Demo-Supp');
    verifier = await staff('Varsha Verifier Demo-Supp');
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    const regular = await open('regular');
    for (const [key, reason] of [
      ['bala', 'Unpaid on purpose for the test.'],
      ['dev', 'Papers awaited for the test.'],
    ] as const)
      await as(preparer, (s) =>
        excludePerson(s, { runId: regular, personId: team.fx.persons[key], reason }),
      );
    await finish(regular);
  }, 900_000);

  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('lists them as left out with why, pays the one included, and only once', async () => {
    const { bala, dev } = team.fx.persons;
    const first = await open('supplementary', 'August, the person whose papers came');
    const listed = await rows(first);
    expect(listed.map((r) => r.personId).sort()).toEqual([bala, dev].sort());
    expect(listed.map((r) => r.state)).toEqual(['excluded', 'excluded']);
    expect(listed.find((r) => r.personId === bala)!.reason).toBe(
      'Left out of the regular run: Unpaid on purpose for the test.',
    );
    // Whoever verifies or approves is told whom the month still owes and this run leaves out.
    const named = async () =>
      (await as(preparer, (s) => runChecks(s, { runId: first }))).checks
        .find((c) => c.key === 'left_unpaid')
        ?.items.map((i) => i.personId)
        .sort();
    expect(await named()).toEqual([bala, dev].sort());
    await as(preparer, (s) => includePerson(s, { runId: first, personId: dev }));
    expect(await named()).toEqual([bala]);
    await finish(first);
    // Once locked the checks are gone from the screen: the payroll home still says who is owed.
    const owed = await as(preparer, (s) => monthsStillUnpaid(s, { now: clock }));
    expect(owed.map((m) => [m.periodFrom, m.runId, m.people.map((x) => x.id)])).toEqual([
      ['2026-08-01', first, [bala]],
    ]);
    const paid = await rows(first);
    expect(Number(paid.find((r) => r.personId === dev)!.net)).toBeGreaterThan(0);
    expect(paid.find((r) => r.personId === bala)).toMatchObject({ state: 'excluded', net: null });

    const second = await open('supplementary', 'August, again');
    expect((await rows(second)).map((r) => [r.personId, r.state])).toEqual([[bala, 'excluded']]);
  }, 900_000);

  it('pays someone already paid the difference as days worked, and nobody left out with it', async () => {
    const { asha, bala } = team.fx.persons;
    const run = await open('supplementary', 'August, days worked and not paid');
    // The regular run paid Asha, so she is added by hand; Bala is owed the month and listed.
    expect((await rows(run)).map((r) => r.personId)).not.toContain(asha);
    expect(await as(preparer, (s) => addOneOffPeople(s, { runId: run, personIds: [asha] }))).toBe(
      1,
    );
    const type = (await as(preparer, (s) => listAdjustmentTypes(s))).find(
      (x) => x.key === SALARY_DAYS_WORKED.key,
    )!;
    // Beside the entry, the days the locked run already paid.
    expect(
      Number(await as(preparer, (s) => paidDaysFor(s, { runId: run, personId: asha }))),
    ).toBeGreaterThan(0);
    const entered = await as(preparer, (s) =>
      requestAdjustment(s, {
        runId: run,
        personId: asha,
        typeId: type.id,
        amount: '200000',
        reason: 'Days worked in August and not paid.',
      }),
    );
    const [request] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entered.id));
    await as(team.reviewer, (s) =>
      approveRequest(s, request!.id, { comment: null }, { now: clock }),
    );
    await finish(run);
    // ₹2,000 and nothing of the salary a second time.
    const sheet = await as(preparer, (s) => getPersonSheet(s, { runId: run, personId: asha }));
    expect(sheet.totals.gross).toBe('200000');
    const after = await rows(run);
    expect(after.filter((r) => r.state !== 'excluded').map((r) => r.personId)).toEqual([asha]);
    expect(after.find((r) => r.personId === bala)).toMatchObject({ state: 'excluded', net: null });

    // Bala is still owed the month and Asha is not listed for it.
    const next = await rows(await open('supplementary', 'August, after the difference'));
    expect(next).toContainEqual(expect.objectContaining({ personId: bala, state: 'excluded' }));
    expect(next.map((r) => r.personId)).not.toContain(asha);
  }, 900_000);
});
