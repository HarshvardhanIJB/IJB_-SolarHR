import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  travelPayments,
  travelPayrollLinks,
  travelSettlements,
  travelTrips,
} from '@solarhr/db';
import { approveRequest, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { setExpensesClockOverride } from '@solarhr/module-expenses';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  addOneOffPeople,
  approveRun,
  cancelRun,
  createRun,
  excludePerson,
  getVariance,
  listAdjustmentTypes,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
  requestAdjustment,
  runChecks,
  runComputeSweep,
  runPeopleLocked,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  includeListed,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { addEmployeeLogin, seedTravelForTest } from './testing';
import {
  cancelTrip,
  chooseRecovery,
  confirmSettlement,
  itemCode,
  recordAdvance,
  recordSettlementPayment,
  saveTrip,
  setTravelClockOverride,
  submitActuals,
  submitTrip,
  unsettledAdvances,
} from './index';

/*
 * A recovery the pay cannot bear in one month, through real payroll runs: the wage-payment cap cuts it in
 * August, payroll carries the rest into September, travel does not offer that part again, and the trip
 * is settled only when what was taken adds up to the balance, to the paisa.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
let clock = at('2026-08-03');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
  setExpensesClockOverride(fn);
  setTravelClockOverride(fn);
};
const ADVANCE = 3_000_000n; // ₹30,000, more than half of a month's pay less the statutory deductions

/*
 * Run twice, each on a database of its own: with September and November paid by the regular run,
 * and with asha left out of those and paid them by a supplementary run. Both take what was carried,
 * and both let go of it once it has been repaid.
 */
describe.each([
  ['the regular run', 'regular'],
  ['a supplementary run', 'left out'],
] as const)('middle months paid by %s', (_, middle) => {
  describe.skipIf(!gate.available)('travel recovery over two payroll runs (database)', () => {
    let t: SeededTestDatabase;
    let team: PayrollTeam;
    let asha: Actor;
    let lead: Actor;
    let payer: Actor;
    let preparer: Actor;
    let runVerifier: Actor;
    let tripId = '';
    const db = () => t.client.db;
    const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
      withScope(db(), actor, work);
    const tripRow = async () =>
      (await db().select().from(travelTrips).where(eq(travelTrips.id, tripId)))[0]!;
    const settlement = async () =>
      (await db().select().from(travelSettlements).where(eq(travelSettlements.tripId, tripId)))[0]!;
    const recovered = async () =>
      db()
        .select()
        .from(travelPayments)
        .where(and(eq(travelPayments.tripId, tripId), eq(travelPayments.kind, 'payroll')))
        .orderBy(asc(travelPayments.paidOn));

    const openRun = async (month: string, label?: string) =>
      (
        await as(preparer, (s) =>
          createRun(s, {
            payGroupId: team.payGroupId,
            kind: label ? 'supplementary' : 'regular',
            month,
            ...(label ? { label } : {}),
          }),
        )
      ).id;
    const compute = async (runId: string) => {
      await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
      expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    };
    const leaveOut = (runId: string, personId: string) =>
      as(preparer, (s) =>
        excludePerson(s, { runId, personId, reason: 'Left out of this run for the test.' }),
      );
    /** A computed run through every stage to paid, and what it says about asha. */
    const finish = async (runId: string, paidOn: string) => {
      await as(preparer, (s) => sendForVerification(s, { runId }));
      const variance = await as(runVerifier, (s) => getVariance(s, { runId }));
      const flagged = variance.available
        ? variance.people.filter((p) => p.flagged).map((p) => p.personId)
        : [];
      if (flagged.length > 0)
        await as(runVerifier, (s) => markReviewed(s, { runId, personIds: flagged }));
      await as(runVerifier, (s) => verifyRun(s, { runId }));
      await as(team.reviewer, (s) => approveRun(s, { runId }));
      await as(preparer, (s) => lockRun(s, { runId }));
      await as(runVerifier, (s) =>
        recordPayment(
          s,
          { runId, paidOn, bankReference: `UTR-${runId.slice(0, 8)}` },
          { now: clock },
        ),
      );
      const people = await as(preparer, (s) => runPeopleLocked(s, { runId }));
      return people.find((p) => p.personId === team.fx.persons.asha)!;
    };
    /**
     * The month paid: by its regular run, or with asha left out of that and paid by a supplementary
     * run.
     */
    const payMonth = async (
      month: string,
      paidOn: string,
      how: 'regular' | 'left out' = 'regular',
    ) => {
      const regular = await openRun(month);
      if (how === 'left out') await leaveOut(regular, team.fx.persons.asha);
      await compute(regular);
      const row = await finish(regular, paidOn);
      if (how === 'regular') return row;
      const supplementary = await openRun(month, 'Left out of the month');
      await includeListed(db(), preparer, supplementary, [team.fx.persons.asha]);
      await compute(supplementary);
      return finish(supplementary, paidOn);
    };

    /** An advance, the trip cancelled after it was paid, nothing spent: all of it is owed back by salary. */
    const owedBack = async (purpose: string, out: string, back: string, advance = ADVANCE) => {
      const fare = 2_000_000n;
      const id = (
        await as(asha, (s) =>
          saveTrip(s, null, {
            purpose,
            visitKind: 'site',
            legs: ['out', 'back'].map((way) => ({
              fromCity: way === 'out' ? 'Pune' : 'Jaipur',
              toCity: way === 'out' ? 'Jaipur' : 'Pune',
              departOn: way === 'out' ? out : back,
              mode: 'train',
              travelClass: 'sleeper',
              isReturn: way === 'back',
              fareEstimatePaise: fare,
              hotelPerNightPaise: 0n,
            })),
            advanceRequestedPaise: advance,
          }),
        )
      ).id;
      await as(asha, (s) => submitTrip(s, id, { now: clock }));
      const [request] = await db()
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.entityId, id));
      await as(lead, (s) => approveRequest(s, request!.id, { comment: null }, { now: clock }));
      await as(payer, (s) =>
        recordAdvance(s, id, {
          amountPaise: advance,
          paidOn: clock.toISOString().slice(0, 10),
          mode: 'bank_transfer',
          reference: `UTR-ADV-${out}`,
        }),
      );
      await as(asha, (s) => cancelTrip(s, id, { reason: 'The client moved the visit.' }));
      await as(asha, (s) => submitActuals(s, id));
      await as(payer, (s) => confirmSettlement(s, id));
      await as(payer, (s) => chooseRecovery(s, id, 'salary'));
      return id;
    };

    beforeAll(async () => {
      clock = at('2026-08-03');
      t = await createSeededTestDatabase();
      await seedTravelForTest(t);
      registerLeaveSeams();
      pin(true);
      team = await createPayrollTeam(t, { prefix: 'WPR', joinerStart: '2026-08-10' });
      await addTeamKyc(t, team, { prefix: 'WPR' });
      lead = team.managers.lead;
      asha = await addEmployeeLogin(t, {
        name: team.fx.names.asha,
        personId: team.fx.persons.asha,
      });
      const staff = async (name: string) =>
        (await createCompStaff(t, { name: `${name} Demo-Rec`, roleKey: 'payroll' })).actor();
      payer = await staff('Pavan Payer');
      preparer = await staff('Prema Preparer');
      runVerifier = await staff('Rohan Runverifier');

      tripId = await owedBack(
        'Commissioning visit that was called off',
        '2026-08-10',
        '2026-08-12',
      );
      clock = at('2026-09-28');
      await closeAttendancePeriod(t, team, {
        from: '2026-07-26',
        to: '2026-08-25',
        holidays: ['2026-08-15'],
        now: clock,
      });
    }, 600_000);
    afterAll(async () => {
      pin(false);
      await t?.drop();
    });

    it('counts only what August took under the cap, and keeps the trip unsettled', async () => {
      const august = await payMonth('2026-08', '2026-08-31');
      const code = `src.travel.${itemCode(tripId)}`;
      const line = august.lines.find((l) => l.code === `recovery.${code}`)!;
      const taken = BigInt(line.amount);
      const carry = august.carryForwards.find((c) => c.code === code)!;
      // The cap on deductions cut it: part was taken, the rest is carried, and they add up.
      expect(carry.reason).toBe('DEDUCTION_CAP');
      expect(taken > 0n && taken < ADVANCE).toBe(true);
      expect(taken + BigInt(carry.amount)).toBe(ADVANCE);
      expect((await recovered()).map((p) => p.amountPaise)).toEqual([taken]);
      expect((await settlement()).payrollCarriedPaise).toBe(ADVANCE - taken);
      expect(await tripRow()).toMatchObject({ status: 'cancelled', settledOn: null });
    }, 300_000);

    it('does not offer the carried part again, and settles at exactly zero when September takes it', async () => {
      const before = (await settlement()).payrollCarriedPaise;
      // The person is now paid by another legal entity than the one the trip belongs to (the database
      // keeps a trip's entity, so the test moves the trip with its triggers off). No run of the trip's
      // entity will offer it; payroll still carries what it could not take, and that must be counted.
      const [other] = (
        await t.client.pool.query(
          'select id from legal_entities where org_id = $1 and id <> $2 limit 1',
          [t.orgId, team.fx.entityId],
        )
      ).rows as { id: string }[];
      const connection = await t.client.pool.connect();
      try {
        await connection.query('begin');
        await connection.query('set local session_replication_role = replica');
        await connection.query('update travel_trips set legal_entity_id = $1 where id = $2', [
          other!.id,
          tripId,
        ]);
        await connection.query('commit');
      } finally {
        connection.release();
      }
      await closeAttendancePeriod(t, team, { from: '2026-08-26', to: '2026-09-25', now: clock });
      clock = at('2026-09-30');
      const september = await payMonth('2026-09', '2026-09-30', middle);
      const code = `src.travel.${itemCode(tripId)}`;
      // Still owed by salary, so the carried-owed check lets payroll take it; travel offered nothing for the
      // same money, and the deduction is counted although no run of the trip's entity made it.
      const mine = september.lines.filter((l) => l.code.endsWith(code));
      expect(mine.map((l) => l.code)).toEqual([`carried.${code}`]);
      expect(BigInt(mine[0]!.amount)).toBe(before);
      const taken = await recovered();
      expect(taken).toHaveLength(2);
      expect(taken.reduce((acc, p) => acc + p.amountPaise, 0n)).toBe(ADVANCE);
      expect((await settlement()).payrollCarriedPaise).toBe(0n);
      expect(await tripRow()).toMatchObject({ status: 'cancelled', settledOn: '2026-09-30' });
    }, 300_000);

    it('lets go of what it carried once finance takes it as a repayment, so nothing is taken twice', async () => {
      // As for someone leaving: the rest is collected from them directly, whatever payroll still carries.
      clock = at('2026-10-01');
      tripId = await owedBack('A second visit that was called off', '2026-10-12', '2026-10-14');
      clock = at('2026-10-28');
      await closeAttendancePeriod(t, team, {
        from: '2026-09-26',
        to: '2026-10-25',
        holidays: ['2026-10-02'],
        now: clock,
      });
      clock = at('2026-10-31');
      const october = await payMonth('2026-10', '2026-10-31');
      const code = `src.travel.${itemCode(tripId)}`;
      const carried = (await settlement()).payrollCarriedPaise;
      expect(carried > 0n).toBe(true);
      expect(october.carryForwards.map((c) => c.code)).toContain(code);

      clock = at('2026-11-02');
      const held = async () =>
        (await as(payer, (s) => unsettledAdvances(s, team.fx.persons.asha, '2026-11-02'))).find(
          (a) => a.tripId === tripId,
        )?.heldByPayrollPaise;
      // While it is recovered by salary that part is payroll's, and a repayment of it is refused.
      expect(await held()).toBe(carried.toString());
      await as(payer, (s) => chooseRecovery(s, tripId, 'repayment'));
      expect(await held()).toBe('0');
      expect(
        await as(payer, (s) =>
          recordSettlementPayment(s, tripId, {
            kind: 'repayment',
            amountPaise: carried,
            paidOn: '2026-11-02',
            mode: 'upi',
            reference: 'UPI-BACK',
          }),
        ),
      ).toMatchObject({ outstandingPaise: '0', settled: true });

      clock = at('2026-11-27');
      await closeAttendancePeriod(t, team, {
        from: '2026-10-26',
        to: '2026-11-25',
        holidays: ['2026-11-11'],
        now: clock,
      });
      clock = at('2026-11-30');
      const november = await payMonth('2026-11', '2026-11-30', middle);
      // The run asked travel before taking the carried line: neither taken nor carried on, and travel
      // stops counting on payroll for it.
      expect(november.lines.filter((l) => l.code.endsWith(code))).toEqual([]);
      expect(november.carryForwards.filter((c) => c.code === code)).toEqual([]);
      expect((await settlement()).payrollCarriedPaise).toBe(0n);
      const paid = await db()
        .select()
        .from(travelPayments)
        .where(eq(travelPayments.tripId, tripId));
      expect(
        paid.filter((p) => p.kind !== 'advance').reduce((acc, p) => acc + p.amountPaise, 0n),
      ).toBe(ADVANCE);
    }, 300_000);

    it('takes it in the supplementary run that pays a month the regular run left the person out of', async () => {
      // ₹5,000 to come back, far below the cap, so the run that pays December takes all of it.
      const owed = 500_000n;
      const { asha: her, bala } = team.fx.persons;
      clock = at('2026-12-01');
      tripId = await owedBack(
        'A third visit that was called off',
        '2026-12-14',
        '2026-12-16',
        owed,
      );
      clock = at('2026-12-28');
      await closeAttendancePeriod(t, team, {
        from: '2026-11-26',
        to: '2026-12-25',
        holidays: ['2026-12-25'],
        now: clock,
      });
      clock = at('2026-12-31');
      const regular = await openRun('2026-12');
      await leaveOut(regular, her);
      await leaveOut(regular, bala);
      await compute(regular);
      await finish(regular, '2026-12-31');
      expect(await recovered()).toEqual([]);

      const links = () =>
        db().select().from(travelPayrollLinks).where(eq(travelPayrollLinks.tripId, tripId));
      const first = await openRun('2026-12', 'Left out of December');
      await includeListed(db(), preparer, first, [her, bala]);
      await compute(first);
      expect(await links()).toHaveLength(1);
      // While that run holds the trip, another of the month says so.
      const other = await openRun('2026-12', 'Another look at December');
      await includeListed(db(), preparer, other, [her]);
      const held = (await as(preparer, (s) => runChecks(s, { runId: other }))).checks.find(
        (c) => c.key === 'held_by_other_run',
      );
      expect(held?.items).toEqual([
        expect.objectContaining({
          personId: her,
          detail: expect.stringContaining('held by the supplementary run of December 2026'),
        }),
      ]);
      await as(preparer, (s) => cancelRun(s, { runId: other }));

      // Left out again after the compute: the trip is let go. Bala keeps the run from being empty.
      await leaveOut(first, her);
      await compute(first);
      expect(await links()).toEqual([]);
      await finish(first, '2026-12-31');
      expect(await recovered()).toEqual([]);

      const second = await openRun('2026-12', 'Left out of December, again');
      await includeListed(db(), preparer, second, [her]);
      await compute(second);
      const row = await finish(second, '2026-12-31');
      const line = row.lines.find((l) => l.code === `recovery.src.travel.${itemCode(tripId)}`)!;
      expect(line.amount).toBe(owed.toString());
      expect((await recovered()).map((p) => p.amountPaise)).toEqual([owed]);
    }, 300_000);

    it('takes nothing on a one-off for days worked to someone who owes a trip and is paid the month', async () => {
      clock = at('2027-01-01');
      tripId = await owedBack(
        'A fourth visit that was called off',
        '2027-01-14',
        '2027-01-16',
        500_000n,
      );
      const personId = team.fx.persons.asha;
      // Asha is paid December already (above): this adds two thousand rupees and nothing else.
      const runId = await openRun('2026-12', 'December, days worked');
      expect(await as(preparer, (s) => addOneOffPeople(s, { runId, personIds: [personId] }))).toBe(
        1,
      );
      const type = (await as(preparer, (s) => listAdjustmentTypes(s))).find(
        (x) => x.key === 'salary_days_worked',
      )!;
      const entered = await as(preparer, (s) =>
        requestAdjustment(s, {
          runId,
          personId,
          typeId: type.id,
          amount: '200000',
          reason: 'Days worked and not paid.',
        }),
      );
      const [request] = await db()
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.entityId, entered.id));
      await as(team.reviewer, (s) =>
        approveRequest(s, request!.id, { comment: null }, { now: clock }),
      );
      await compute(runId);
      const row = await finish(runId, '2027-01-01');
      expect(row.lines.filter((l) => l.code.includes('src.travel.'))).toEqual([]);
      expect(row.lines.find((l) => l.code.includes('salary_days_worked'))?.amount).toBe('200000');
      expect(await recovered()).toEqual([]);
    }, 300_000);
  });
});
