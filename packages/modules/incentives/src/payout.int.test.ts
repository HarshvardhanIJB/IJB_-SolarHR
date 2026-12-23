import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  incentiveCycles,
  incentiveLines,
  incentiveStatements,
} from '@solarhr/db';
import { AccessDeniedError, approveRequest, withScope, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import {
  approveRun,
  createRun,
  excludePerson,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  runComputeSweep,
  runPeopleLocked,
  sendForVerification as sendRunForVerification,
  setPayrollRunClockOverride,
  verifyRun as verifyRunStage,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  approveCycle,
  approveRelease,
  claimIncentivesForSettlement,
  computeCycleNow,
  createCycle,
  createScheme,
  enterInput,
  getCycle,
  incentiveClawbacksDue,
  incentivesDue,
  recordRunTaken,
  requestRelease,
  sendBackCycle,
  sendForVerification,
  setIncentivesClockOverride,
  verifyCycle,
  type SchemeSpec,
} from './index';
import { seedIncentivesForTest } from './testing';

/*
 * Incentives through real payroll runs, locked: a clawback that net pay cannot cover, taken over three
 * runs to exactly zero; a line no run can take, released by two people so the cycle is not held for ever;
 * a leaver's clawback that does not hold the cycle and is claimed by a settlement, which payroll then
 * leaves alone; a second run asked for the same lines, which cannot lock; and a send-back that waits for
 * the lock of the run instead of racing it. Invented people, fixed dates, pinned clocks.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));
let clock = at('2026-09-28');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
  setIncentivesClockOverride(fn);
};

const SPEC: SchemeSpec = {
  measureKey: 'units',
  eligibleDepartments: '',
  eligibleGrades: '',
  eligibleDesignations: '',
  eligiblePeople: '',
  noticeEligible: false,
  rounding: 'nearest',
  capPerCycle: '0',
  capPerYear: '0',
  capYear: 'fy',
  cycle: 'monthly',
  cycleAnchor: '2026-08-01',
  payComponent: 'incentive',
  personPart: 'by_day',
  cutoffDay: 1,
  shortCycle: 'prorate',
  slabMode: 'all_units',
  slabs: [{ upTo: null, rate: '1000' }],
};

const CLAWBACK = 5_500_000n;
const SMALL_CLAWBACK = 100_000n;

describe.skipIf(!gate.available)('incentives through payroll (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let schemeId = '';
  let august = '';
  let devClawback = '';
  const runs: string[] = [];
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const person = (key: keyof PayrollTeam['fx']['persons']) => team.fx.persons[key];
  const rejection = async (promise: PromiseLike<unknown>) => {
    try {
      await promise;
      return null;
    } catch (error) {
      return error as { code?: string; message: string };
    }
  };
  const linesOf = (cycleId: string) =>
    db()
      .select()
      .from(incentiveLines)
      .where(eq(incentiveLines.cycleId, cycleId))
      .orderBy(asc(incentiveLines.kind), asc(incentiveLines.personId));
  const lineOf = async (cycleId: string, key: keyof PayrollTeam['fx']['persons'], kind: string) =>
    (await linesOf(cycleId)).find((l) => l.personId === person(key) && l.kind === kind)!;
  const statusOf = async (cycleId: string) =>
    (await db().select().from(incentiveCycles).where(eq(incentiveCycles.id, cycleId)))[0]!.status;
  const figure = (key: 'lead' | 'bala', value: string, over = {}) => ({
    schemeId,
    measure: 'value' as const,
    personId: person(key),
    ref: '',
    periodFrom: '2026-08-01',
    periodTo: '2026-08-31',
    occurredOn: '2026-08-15',
    value,
    shares: [],
    evidence: 'Site log',
    ...over,
  });

  /** One regular run from opening to lock, by different people as the stages require. */
  async function runMonth(month: string, exclude: string[] = []): Promise<string> {
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month }),
    );
    for (const personId of exclude)
      await as(preparer, (s) =>
        excludePerson(s, { runId: run.id, personId, reason: 'Left out of this run for the test.' }),
      );
    await finishRun(run.id);
    return run.id;
  }
  async function finishRun(runId: string, lock = true): Promise<void> {
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    await as(preparer, (s) => sendRunForVerification(s, { runId }));
    const variance = await as(verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    await as(verifier, (s) => verifyRunStage(s, { runId }));
    await as(team.reviewer, (s) => approveRun(s, { runId }));
    if (lock) await as(preparer, (s) => lockRun(s, { runId }));
  }
  const month = (from: string, to: string, holidays: string[]) =>
    closeAttendancePeriod(t, team, { from, to, holidays, now: clock });
  const incentiveLines_ = async (runId: string, key: keyof PayrollTeam['fx']['persons']) =>
    (await as(preparer, (s) => runPeopleLocked(s, { runId })))
      .find((p) => p.personId === person(key))!
      .lines.filter((l) => l.code.includes('src.incentives.'));
  const carriedOf = async (runId: string, key: keyof PayrollTeam['fx']['persons']) =>
    (await as(preparer, (s) => runPeopleLocked(s, { runId })))
      .find((p) => p.personId === person(key))!
      .carryForwards.filter((c) => c.code.includes('src.incentives.'));

  async function approvedCycle(route: 'next_regular' | 'off_cycle' = 'next_regular') {
    const opened = await as(team.admin, (s) => createCycle(s, { schemeId, route }));
    await as(team.admin, (s) => computeCycleNow(s, opened.id));
    return opened.id;
  }
  async function approve(cycleId: string, by = team.admin): Promise<void> {
    await as(by, (s) => sendForVerification(s, { cycleId }));
    await as(verifier, (s) => verifyCycle(s, { cycleId }));
    await as(team.reviewer, (s) => approveCycle(s, { cycleId }));
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedIncentivesForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'VINCEN', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'VINCEN', noBank: [] });
    const staff = (name: string, roleKey: string) =>
      createCompStaff(t, { name, roleKey }).then((x) => x.actor());
    preparer = await staff('Prema Preparer Demo-Payout', 'payroll');
    verifier = await staff('Vikram Verifier Demo-Payout', 'payroll');
    const hrExec = await staff('Hema Executive Demo-Payout', 'hr_executive');
    const made = await as(team.hr, (s) =>
      createScheme(s, {
        code: 'payoutrev',
        name: 'Payout scheme (invented)',
        kind: 'slab',
        effectiveFrom: '2026-08-01',
        spec: SPEC,
      }),
    );
    schemeId = made.id;
    const [pending] = await db()
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, 'rules.version'),
          eq(approvalRequests.status, 'pending'),
        ),
      );
    await as(team.reviewer, (s) =>
      approveRequest(s, pending!.id, { comment: null }, { now: clock }),
    );
    await as(hrExec, (s) => enterInput(s, figure('lead', '10')));
    await as(hrExec, (s) => enterInput(s, figure('bala', '4.5')));
    // The August cycle: Lead's units, Bala's units (whom no run can pay: another legal entity), and two clawbacks.
    august = await approvedCycle();
    const lead = await lineOf(august, 'lead', 'earning');
    await db()
      .update(incentiveLines)
      .set({ legalEntityId: randomUUID() })
      .where(eq(incentiveLines.id, (await lineOf(august, 'bala', 'earning')).id));
    for (const [key, amount] of [
      ['dev', CLAWBACK],
      ['chetan', SMALL_CLAWBACK],
    ] as const)
      await db()
        .insert(incentiveLines)
        .values({
          orgId: t.orgId,
          cycleId: august,
          personId: person(key),
          kind: 'clawback',
          legalEntityId: lead.legalEntityId,
          amountPaise: amount,
          rawPaise: amount,
          steps: [
            {
              code: 'clawback',
              params: {
                awardedOn: '2026-03-31',
                leftOn: '2026-07-01',
                amountPaise: amount.toString(),
              },
            },
          ],
        });
    await approve(august);
    devClawback = (await lineOf(august, 'dev', 'clawback')).id;
  }, 900_000);

  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  describe('August', () => {
    it('pays Lead to the paisa, takes what net pay bears of a clawback and carries the rest', async () => {
      await month('2026-07-26', '2026-08-25', ['2026-08-15']);
      runs[0] = await runMonth('2026-08', [person('chetan')]);
      expect((await incentiveLines_(runs[0], 'lead')).map((l) => l.amount)).toEqual(['1000000']);
      const dev = await lineOf(august, 'dev', 'clawback');
      const taken = (await incentiveLines_(runs[0], 'dev')).map((l) => BigInt(l.amount));
      expect(taken).toHaveLength(1);
      expect(taken[0]!).toBeGreaterThan(0n);
      expect(taken[0]!).toBeLessThan(CLAWBACK);
      expect(dev).toMatchObject({ paidRunId: runs[0], recoveredPaise: taken[0]! });
      // The engine carries the shortfall by its own rule and names it.
      const carried = await carriedOf(runs[0], 'dev');
      expect(carried.map((c) => BigInt(c.amount))).toEqual([CLAWBACK - taken[0]!]);
      // Bala's line is offered to no run (another legal entity) and Chetan was left out of the run.
      expect(await incentiveLines_(runs[0], 'bala')).toEqual([]);
      expect((await lineOf(august, 'chetan', 'clawback')).paidRunId).toBeNull();
    });

    it('is not held for ever by a line no run can take, nor by a leaver’s clawback', async () => {
      // The cycle is approved still: Bala's earning is unpaid and no run can take it.
      expect(await statusOf(august)).toBe('approved');
      const view = await as(team.hr, (s) => getCycle(s, august));
      expect(view.stuck.map((x) => x.name.split(' ')[0])).toEqual(['Bala']);
      const bala = await lineOf(august, 'bala', 'earning');
      // One person asks, a different person approves; nobody does both, nor for their own pay.
      await as(team.hr, (s) =>
        requestRelease(s, { lineId: bala.id, reason: 'Moved to another entity' }),
      );
      expect(
        await rejection(as(team.hr, (s) => approveRelease(s, { lineId: bala.id }))),
      ).toBeInstanceOf(AccessDeniedError);
      expect(await statusOf(august)).toBe('approved');
      await as(team.reviewer, (s) => approveRelease(s, { lineId: bala.id }));
      // It leaves payroll and stays owed; the cycle is paid, and Chetan's clawback does not hold it.
      expect(await statusOf(august)).toBe('paid');
      const released = await lineOf(august, 'bala', 'earning');
      expect(released).toMatchObject({ paidRunId: null, releaseApprovedBy: team.reviewer.userId });
      const due = await as(team.hr, (s) => incentivesDue(s, person('bala'), '2026-09-28'));
      expect(due.amountPaise).toBe('450000');
      expect(due.items[0]).toMatchObject({ released: true });
      // Statements are made for those payroll paid, not for the released line.
      const statements = await db()
        .select()
        .from(incentiveStatements)
        .where(eq(incentiveStatements.cycleId, august));
      expect(statements.map((x) => x.personId)).toEqual([person('lead')]);
      // The database refuses to release a line twice or to pay a released one.
      await expect(
        db()
          .update(incentiveLines)
          .set({ paidRunId: randomUUID(), paidOn: '2026-09-28' })
          .where(eq(incentiveLines.id, bala.id)),
      ).rejects.toThrow();
    });
  });

  describe('September: the settlement’s claim and the shortfall', () => {
    it('leaves alone what a settlement claimed, and takes the carried shortfall', async () => {
      // Chetan left: the unrecovered clawback goes to the settlement, which claims it.
      const owed = await as(team.hr, (s) =>
        incentiveClawbacksDue(s, person('chetan'), '2026-09-28'),
      );
      expect(owed.dueNowPaise).toBe(SMALL_CLAWBACK.toString());
      const claimed = await as(team.hr, (s) =>
        claimIncentivesForSettlement(s, { personId: person('chetan'), reference: 'FNF-DEMO-001' }),
      );
      expect(claimed.clawbackPaise).toBe(SMALL_CLAWBACK.toString());
      expect(
        (await as(team.hr, (s) => incentiveClawbacksDue(s, person('chetan'), '2026-09-28')))
          .dueNowPaise,
      ).toBe('0');
      await month('2026-08-26', '2026-09-25', []);
      runs[1] = await runMonth('2026-09');
      // Payroll offers Chetan nothing, though he is in this run; Bala's released line is not offered either.
      expect(await incentiveLines_(runs[1], 'chetan')).toEqual([]);
      expect(await incentiveLines_(runs[1], 'bala')).toEqual([]);
      // Dev's shortfall is taken again by the engine, and credited to the clawback.
      const carried = await incentiveLines_(runs[1], 'dev');
      expect(carried.length).toBe(1);
      expect(carried[0]!.code).toContain('carried.');
      const dev = await db()
        .select()
        .from(incentiveLines)
        .where(eq(incentiveLines.id, devClawback));
      expect(dev[0]!.recoveredPaise).toBeGreaterThan(0n);
      expect(dev[0]!.paidRunId).toBe(runs[0]);
    });

    it('is recovered to exactly zero over the runs, each of which locks', async () => {
      clock = at('2026-10-28');
      let recovered = (
        await db().select().from(incentiveLines).where(eq(incentiveLines.id, devClawback))
      )[0]!.recoveredPaise;
      let locked = 2;
      for (const [from, to, holidays, m] of [
        ['2026-09-26', '2026-10-25', ['2026-10-02'], '2026-10'],
        ['2026-10-26', '2026-11-25', ['2026-11-11'], '2026-11'],
      ] as const) {
        if (recovered === CLAWBACK) break;
        if (m === '2026-11') clock = at('2026-11-28');
        await month(from, to, [...holidays]);
        runs.push(await runMonth(m));
        locked += 1;
        recovered = (
          await db().select().from(incentiveLines).where(eq(incentiveLines.id, devClawback))
        )[0]!.recoveredPaise;
      }
      expect(recovered).toBe(CLAWBACK);
      expect(locked).toBeGreaterThanOrEqual(3);
      const view = await as(team.hr, (s) => incentiveClawbacksDue(s, person('dev'), '2026-11-28'));
      expect(view.dueNowPaise).toBe('0');
    }, 1_800_000);
  });

  describe('a second run asked for the same lines', () => {
    it('cannot lock once the first has taken them', async () => {
      clock = at('2026-11-28');
      const hrExec = await createCompStaff(t, {
        name: 'Hana Entry Demo-Payout',
        roleKey: 'hr_executive',
      }).then((x) => x.actor());
      await as(hrExec, (s) =>
        enterInput(s, {
          ...figure('lead', '3'),
          periodFrom: '2026-09-01',
          periodTo: '2026-09-30',
          occurredOn: '2026-09-10',
        }),
      );
      const september = await approvedCycle('off_cycle');
      await approve(september);
      const makeRun = async (label: string) => {
        const run = await as(preparer, (s) =>
          createRun(s, {
            payGroupId: team.payGroupId,
            kind: 'off_cycle',
            payDate: '2026-11-28',
            label,
            personIds: [person('lead')],
          }),
        );
        await finishRun(run.id, false);
        return run.id;
      };
      const first = await makeRun('Incentives A');
      const second = await makeRun('Incentives B');
      await as(preparer, (s) => lockRun(s, { runId: first }));
      expect((await incentiveLines_(first, 'lead')).map((l) => l.amount)).toEqual(['300000']);
      // The second run cannot lock: its lines are taken (the run's own replay or the lines' hook says so).
      expect(await rejection(as(preparer, (s) => lockRun(s, { runId: second })))).not.toBeNull();
      // The line was paid once, by the first run.
      const line = await lineOf(september, 'lead', 'earning');
      expect(line.paidRunId).toBe(first);
      expect(await statusOf(september)).toBe('paid');
    }, 900_000);
  });

  describe('a send-back and the lock of a run', () => {
    it('waits for the lock: it does not reopen a cycle a run is taking, and the paid line survives', async () => {
      clock = at('2026-12-05');
      const hrExec = await createCompStaff(t, {
        name: 'Hari Entry Demo-Payout',
        roleKey: 'hr_executive',
      }).then((x) => x.actor());
      for (const [key, value] of [
        ['lead', '2'],
        ['bala', '1'],
      ] as const)
        await as(hrExec, (s) =>
          enterInput(s, {
            ...figure(key, value),
            periodFrom: '2026-10-01',
            periodTo: '2026-10-31',
            occurredOn: '2026-10-10',
          }),
        );
      const november = await approvedCycle();
      // Bala's line stays unpaid (and in this cycle's own entity), so the cycle stays approved after the lock.
      await approve(november);
      const lead = await lineOf(november, 'lead', 'earning');
      const taken = new Map([[lead.id, { amount: lead.amountPaise, carried: false, held: false }]]);
      let release!: () => void;
      const gateOpen = new Promise<void>((resolve) => {
        release = resolve;
      });
      // The run's lock, in a transaction that stays open: what the lock hook does, up to its commit.
      const locking = as(team.admin, async (s) => {
        await recordRunTaken(s, {
          runId: randomUUID(),
          payDate: '2026-11-30',
          taken,
          released: [],
        });
        await gateOpen;
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      const sending = rejection(
        as(team.hr, (s) =>
          sendBackCycle(s, { cycleId: november, comment: 'Wait, one more check' }),
        ),
      );
      const state = await Promise.race([
        sending.then(() => 'finished'),
        new Promise<string>((resolve) => setTimeout(() => resolve('waiting'), 800)),
      ]);
      expect(state).toBe('waiting');
      release();
      await locking;
      const refused = await sending;
      expect(refused?.code).toBe('errors.incentives.cannotSendBack');
      // The paid line is still there, once; the cycle was not reopened.
      expect(await statusOf(november)).toBe('approved');
      expect((await lineOf(november, 'lead', 'earning')).paidRunId).not.toBeNull();
      await expect(
        db().delete(incentiveLines).where(eq(incentiveLines.id, lead.id)),
      ).rejects.toThrow();
    }, 600_000);
  });
});
