import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from '@solarhr/db/orm';
import { approvalRequests, travelPayments, travelSettlements, travelTrips } from '@solarhr/db';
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
  approveRun,
  createRun,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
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
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { addEmployeeLogin, seedTravelForTest } from './testing';
import {
  cancelTrip,
  carriedRecoveryOwed,
  chooseRecovery,
  confirmSettlement,
  itemCode,
  recordAdvance,
  recordSettlementPayment,
  saveTrip,
  setTravelClockOverride,
  submitActuals,
  submitTrip,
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

  /** A regular run of the month through every stage to paid, and what it says about asha. */
  const payMonth = async (month: string, paidOn: string) => {
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month }),
    );
    const runId = run.id;
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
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
      recordPayment(s, { runId, paidOn, bankReference: `UTR-${month}` }, { now: clock }),
    );
    const people = await as(preparer, (s) => runPeopleLocked(s, { runId }));
    return people.find((p) => p.personId === team.fx.persons.asha)!;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedTravelForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WPR', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WPR' });
    lead = team.managers.lead;
    asha = await addEmployeeLogin(t, { name: team.fx.names.asha, personId: team.fx.persons.asha });
    const staff = async (name: string) =>
      (await createCompStaff(t, { name: `${name} Demo-Rec`, roleKey: 'payroll' })).actor();
    payer = await staff('Pavan Payer');
    preparer = await staff('Prema Preparer');
    runVerifier = await staff('Rohan Runverifier');

    // An advance, the trip cancelled after it was paid, nothing spent: all of it is owed back.
    const fare = 2_000_000n;
    tripId = (
      await as(asha, (s) =>
        saveTrip(s, null, {
          purpose: 'Commissioning visit that was called off',
          visitKind: 'site',
          legs: ['out', 'back'].map((way) => ({
            fromCity: way === 'out' ? 'Pune' : 'Jaipur',
            toCity: way === 'out' ? 'Jaipur' : 'Pune',
            departOn: way === 'out' ? '2026-08-10' : '2026-08-12',
            mode: 'train',
            travelClass: 'sleeper',
            isReturn: way === 'back',
            fareEstimatePaise: fare,
            hotelPerNightPaise: 0n,
          })),
          advanceRequestedPaise: ADVANCE,
        }),
      )
    ).id;
    await as(asha, (s) => submitTrip(s, tripId, { now: clock }));
    const [request] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, tripId));
    await as(lead, (s) => approveRequest(s, request!.id, { comment: null }, { now: clock }));
    await as(payer, (s) =>
      recordAdvance(s, tripId, {
        amountPaise: ADVANCE,
        paidOn: '2026-08-03',
        mode: 'bank_transfer',
        reference: 'UTR-ADV-REC',
      }),
    );
    await as(asha, (s) => cancelTrip(s, tripId, { reason: 'The client moved the visit.' }));
    await as(asha, (s) => submitActuals(s, tripId));
    await as(payer, (s) => confirmSettlement(s, tripId));
    await as(payer, (s) => chooseRecovery(s, tripId, 'salary'));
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
    const stillOwed = () =>
      as(preparer, (s) =>
        carriedRecoveryOwed(s, team.fx.persons.asha, `src.travel.${itemCode(tripId)}`),
      );
    expect(await stillOwed()).toBe(before);
    // Finance switches to repayment: what payroll carries is not to be repaid as well.
    await as(payer, (s) => chooseRecovery(s, tripId, 'repayment'));
    expect(await stillOwed()).toBe(0n);
    await expect(
      as(payer, (s) =>
        recordSettlementPayment(s, tripId, {
          kind: 'repayment',
          amountPaise: before,
          paidOn: '2026-09-28',
          mode: 'upi',
          reference: 'UPI-TWICE',
        }),
      ),
    ).rejects.toThrow('errors.travel.recoveryInRun');
    await closeAttendancePeriod(t, team, { from: '2026-08-26', to: '2026-09-25', now: clock });
    clock = at('2026-09-30');
    const september = await payMonth('2026-09', '2026-09-30');
    const code = `src.travel.${itemCode(tripId)}`;
    // Only payroll's own carried line (travel offered nothing for the same money), counted although the
    // route is no longer "salary".
    const mine = september.lines.filter((l) => l.code.endsWith(code));
    expect(mine.map((l) => l.code)).toEqual([`carried.${code}`]);
    expect(BigInt(mine[0]!.amount)).toBe(before);
    const taken = await recovered();
    expect(taken).toHaveLength(2);
    expect(taken.reduce((acc, p) => acc + p.amountPaise, 0n)).toBe(ADVANCE);
    expect((await settlement()).payrollCarriedPaise).toBe(0n);
    expect(await tripRow()).toMatchObject({ status: 'cancelled', settledOn: '2026-09-30' });
  }, 300_000);
});
