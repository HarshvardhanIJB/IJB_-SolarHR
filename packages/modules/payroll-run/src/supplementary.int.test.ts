import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withScope, type Actor } from '@solarhr/core';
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
import { setPayrollRunClockOverride } from './clock';
import {
  approveRun,
  createRun,
  excludePerson,
  getVariance,
  includePerson,
  listRunPeople,
  lockRun,
  markReviewed,
  queueCompute,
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
    await as(preparer, (s) => includePerson(s, { runId: first, personId: dev }));
    await finish(first);
    const paid = await rows(first);
    expect(Number(paid.find((r) => r.personId === dev)!.net)).toBeGreaterThan(0);
    expect(paid.find((r) => r.personId === bala)).toMatchObject({ state: 'excluded', net: null });

    const second = await open('supplementary', 'August, again');
    expect((await rows(second)).map((r) => [r.personId, r.state])).toEqual([[bala, 'excluded']]);
  }, 900_000);
});
