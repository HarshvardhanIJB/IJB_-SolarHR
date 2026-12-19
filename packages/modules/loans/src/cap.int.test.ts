import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq } from '@solarhr/db/orm';
import { loanInstalments, loanRecoveries, loans } from '@solarhr/db';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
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
  getPersonSheet,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { disburseLoan, getLoan, requestLoan, setLoansClockOverride } from './index';
import { seedLoansForTest } from './testing';

/*
 * A loan whose instalment is more than the law lets be deducted in a month, three months running.
 * The demo wage-payment rule caps all deductions at half of wages, so each of August, September and
 * October takes what is left of that half after the statutory deductions and carries the rest; the
 * schedule says so and the expected last month moves from October to November, where the carried
 * amount is taken and the loan closes at exactly zero. Real payroll runs, invented people.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string) => new Date(zonedMs(date, '10:00', TZ));
let clock = at('2026-09-28');
const loansNow = at('2026-08-03');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
  setLoansClockOverride(on ? () => loansNow : null);
};

const PRINCIPAL = 7_500_000n;
const INSTALMENT = 2_500_000n;

describe.skipIf(!gate.available)('an instalment above the deduction cap (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let loanId = '';
  let serial = '';
  let lastRun = '';
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const parts = () =>
    db()
      .select()
      .from(loanInstalments)
      .where(eq(loanInstalments.loanId, loanId))
      .orderBy(asc(loanInstalments.no));
  const detail = () => as(team.hr, (s) => getLoan(s, loanId));
  const recovered = async () =>
    (await db().select().from(loanRecoveries).where(eq(loanRecoveries.loanId, loanId))).reduce(
      (total, r) => total + r.amountPaise,
      0n,
    );

  async function runMonth(month: string): Promise<string> {
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month }),
    );
    await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: clock }));
    const swept = await runComputeSweep(db(), { now: clock });
    expect(swept.failed).toBe(0);
    await as(preparer, (s) => sendForVerification(s, { runId: run.id }));
    const variance = await as(verifier, (s) => getVariance(s, { runId: run.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
    await as(verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(team.reviewer, (s) => approveRun(s, { runId: run.id }));
    await as(preparer, (s) => lockRun(s, { runId: run.id }));
    return run.id;
  }

  /** The instalment of this month is short by the cap, and the loan says when it will now end. */
  async function shortThisMonth(no: number): Promise<void> {
    const part = (await parts())[no - 1]!;
    expect(part.status).toBe('short');
    expect(part.carriedReason).toBe('DEDUCTION_CAP');
    expect(part.recoveredPaise).toBeLessThan(INSTALMENT);
    expect(part.recoveredPaise + part.carriedPaise).toBe(INSTALMENT);
    const view = await detail();
    expect(view.instalments[no - 1]).toMatchObject({ carriedReason: 'DEDUCTION_CAP' });
    expect(view.plannedEndMonth).toBe('2026-10-01');
    expect(view.expectedEndMonth).toBe('2026-11-01');
    expect(BigInt(view.outstandingPaise)).toBe(PRINCIPAL - (await recovered()));
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLoansForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WCP', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WCP', noBank: [] });
    const staff = (name: string, roleKey: string) =>
      createCompStaff(t, { name, roleKey }).then((x) => x.actor());
    preparer = await staff('Priya Preparer Demo-Cap', 'payroll');
    verifier = await staff('Varun Verifier Demo-Cap', 'payroll');
    const payer = await staff('Pooja Payer Demo-Cap', 'payroll');
    const asked = await as(team.hr, (s) =>
      requestLoan(s, {
        personId: team.fx.persons.dev,
        kind: 'loan',
        principal: PRINCIPAL.toString(),
        instalments: 3,
        startMonth: '2026-08-01',
        purpose: 'Invented purpose for the test.',
      }),
    );
    loanId = asked.id;
    serial = asked.serial;
    await as(team.reviewer, (s) =>
      approveRequest(s, asked.approvalRequestId, { comment: null }, { now: clock }),
    );
    await as(payer, (s) =>
      disburseLoan(s, loanId, { reference: 'NEFT-DEMO-CAP', paidOn: '2026-08-03' }),
    );
  }, 600_000);

  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('carries part of each of three instalments and says why', async () => {
    const months = [
      { month: '2026-08', from: '2026-07-26', to: '2026-08-25', holidays: ['2026-08-15'] },
      { month: '2026-09', from: '2026-08-26', to: '2026-09-25', holidays: [] },
      { month: '2026-10', from: '2026-09-26', to: '2026-10-25', holidays: ['2026-10-02'] },
    ];
    for (const [index, m] of months.entries()) {
      if (index === 2) clock = at('2026-10-28');
      await closeAttendancePeriod(t, team, {
        from: m.from,
        to: m.to,
        holidays: m.holidays,
        now: clock,
      });
      await runMonth(m.month);
      await shortThisMonth(index + 1);
    }
  }, 1_800_000);

  it('takes the carried amount the month after and closes at exactly zero', async () => {
    clock = at('2026-11-28');
    await closeAttendancePeriod(t, team, {
      from: '2026-10-26',
      to: '2026-11-25',
      // The demo company holiday of the month: nobody punches on it.
      holidays: ['2026-11-11'],
      now: clock,
    });
    lastRun = await runMonth('2026-11');
    const all = await parts();
    expect(
      all.every((p) => p.status === 'recovered' && p.carriedPaise === 0n && !p.carriedReason),
    ).toBe(true);
    expect(all.reduce((total, p) => total + p.recoveredPaise, 0n)).toBe(PRINCIPAL);
    expect(await recovered()).toBe(PRINCIPAL);
    const [loan] = await db().select().from(loans).where(eq(loans.id, loanId));
    expect(loan).toMatchObject({
      status: 'closed',
      closeReason: 'repaid',
      closedOn: '2026-11-30',
    });
    expect((await detail()).outstandingPaise).toBe('0');
  }, 900_000);

  it('names the loan on the sheet where the carried amount is taken', async () => {
    const sheet = await as(preparer, (s) =>
      getPersonSheet(s, { runId: lastRun, personId: team.fx.persons.dev }),
    );
    const carried = sheet.sections
      .flatMap((x) => x.lines)
      .filter((l) => l.code.startsWith('carried.src.loans.'));
    expect(carried.length).toBeGreaterThan(0);
    for (const line of carried) {
      expect(line.label).toContain(serial);
      expect(line.label).toContain('carried from an earlier month');
    }
  });
});
