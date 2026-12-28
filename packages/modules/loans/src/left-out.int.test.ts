import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq } from '@solarhr/db/orm';
import { loanInstalments } from '@solarhr/db';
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
  excludePerson,
  getPersonSheet,
  getVariance,
  listRunPeople,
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
  includeListed,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { disburseLoan, requestLoan, setLoansClockOverride } from './index';
import { seedLoansForTest } from './testing';

/*
 * Someone with a loan is left out of August's regular run and paid August by a supplementary run.
 * A loan of 18,000 rupees in three instalments of 6,000 from August: the supplementary run takes
 * August's, and September's run takes September's alone. Real payroll runs, invented people.
 */

const gate = await databaseTestGate();
const at = (date: string) => new Date(zonedMs(date, '10:00', 'Asia/Kolkata'));
const clock = at('2026-09-28');
const loansNow = at('2026-08-03');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
  setLoansClockOverride(on ? () => loansNow : null);
};

const INSTALMENT = 600_000n;

describe.skipIf(!gate.available)('a loan of someone the regular run left out (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let loanId = '';
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const parts = () =>
    db()
      .select()
      .from(loanInstalments)
      .where(eq(loanInstalments.loanId, loanId))
      .orderBy(asc(loanInstalments.no));

  async function run(
    month: string,
    kind: 'regular' | 'supplementary',
    leftOut: string[] = [],
  ): Promise<string> {
    const made = await as(preparer, (s) =>
      createRun(s, {
        payGroupId: team.payGroupId,
        kind,
        month,
        ...(kind === 'supplementary' ? { label: 'Left out of the month' } : {}),
      }),
    );
    for (const personId of leftOut)
      await as(preparer, (s) =>
        excludePerson(s, {
          runId: made.id,
          personId,
          reason: 'Left out of this run for the test.',
        }),
      );
    if (kind === 'supplementary') {
      // Dev, left out of the regular run, is listed as left out; HR includes him to pay him.
      const listed = await as(preparer, (s) => listRunPeople(s, { runId: made.id }));
      expect(listed.map((p) => [p.personId, p.state])).toEqual([[team.fx.persons.dev, 'excluded']]);
      await includeListed(db(), preparer, made.id, [team.fx.persons.dev]);
    }
    await as(preparer, (s) => queueCompute(s, { runId: made.id }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    await as(preparer, (s) => sendForVerification(s, { runId: made.id }));
    const variance = await as(verifier, (s) => getVariance(s, { runId: made.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId: made.id, personIds: flagged }));
    await as(verifier, (s) => verifyRun(s, { runId: made.id }));
    await as(team.reviewer, (s) => approveRun(s, { runId: made.id }));
    await as(preparer, (s) => lockRun(s, { runId: made.id }));
    return made.id;
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLoansForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WLO', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WLO', noBank: [] });
    const staff = (name: string, roleKey: string) =>
      createCompStaff(t, { name, roleKey }).then((x) => x.actor());
    preparer = await staff('Parul Preparer Demo-Out', 'payroll');
    verifier = await staff('Vinay Verifier Demo-Out', 'payroll');
    const payer = await staff('Palak Payer Demo-Out', 'payroll');
    const asked = await as(team.hr, (s) =>
      requestLoan(s, {
        personId: team.fx.persons.dev,
        kind: 'loan',
        principal: (3n * INSTALMENT).toString(),
        instalments: 3,
        startMonth: '2026-08-01',
        purpose: 'Invented purpose for the test.',
      }),
    );
    loanId = asked.id;
    await as(team.reviewer, (s) =>
      approveRequest(s, asked.approvalRequestId, { comment: null }, { now: clock }),
    );
    await as(payer, (s) =>
      disburseLoan(s, loanId, { reference: 'NEFT-DEMO-OUT', paidOn: '2026-08-03' }),
    );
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

  it('is taken by the supplementary run that pays them the month', async () => {
    await run('2026-08', 'regular', [team.fx.persons.dev]);
    expect((await parts()).map((p) => p.status)).toEqual(['scheduled', 'scheduled', 'scheduled']);
    const supplementary = await run('2026-08', 'supplementary');
    const [first, second] = await parts();
    expect(first).toMatchObject({
      status: 'recovered',
      recoveredPaise: INSTALMENT,
      runId: supplementary,
    });
    expect(second!.status).toBe('scheduled');
    const sheet = await as(preparer, (s) =>
      getPersonSheet(s, { runId: supplementary, personId: team.fx.persons.dev }),
    );
    const lines = sheet.sections
      .flatMap((x) => x.lines)
      .filter((l) => l.code.includes('src.loans.'));
    expect(lines.map((l) => l.amount)).toEqual([INSTALMENT.toString()]);
  }, 1_800_000);

  it('leaves September one instalment to take, not two', async () => {
    await closeAttendancePeriod(t, team, { from: '2026-08-26', to: '2026-09-25', now: clock });
    const september = await run('2026-09', 'regular');
    const [, second, third] = await parts();
    expect(second).toMatchObject({ status: 'recovered', runId: september });
    expect(third!.status).toBe('scheduled');
  }, 900_000);
});
