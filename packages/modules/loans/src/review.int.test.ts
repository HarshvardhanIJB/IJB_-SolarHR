import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from '@solarhr/db/orm';
import { employments, loanInstalments, loanRecoveries, loans } from '@solarhr/db';
import { approveRequest, createDelegation, loadActor, withScope, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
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
import { disburseLoan, getLoan, requestChange, requestLoan, setLoansClockOverride } from './index';
import { seedLoansForTest } from './testing';

/*
 * What the independent review of WP-38 found in loans, each as its own case against the services.
 * Invented people; every date is fixed and the clocks are pinned.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string) => new Date(zonedMs(date, '10:00', TZ));
let clock = at('2026-09-28');
let loansNow = at('2026-08-03');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
  setLoansClockOverride(on ? () => loansNow : null);
};

describe.skipIf(!gate.available)('review findings: loans (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let payer: Actor;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const decide = (actor: Actor, requestId: string) =>
    as(actor, (s) => approveRequest(s, requestId, { comment: null }, { now: clock }));
  const parts = (loanId: string) =>
    db()
      .select()
      .from(loanInstalments)
      .where(eq(loanInstalments.loanId, loanId))
      .orderBy(asc(loanInstalments.no));
  const ledger = (loanId: string) =>
    db().select().from(loanRecoveries).where(eq(loanRecoveries.loanId, loanId));

  const raise = (
    key: keyof PayrollTeam['fx']['persons'],
    principal: string,
    instalments: number,
    startMonth: string,
  ) =>
    as(team.hr, (s) =>
      requestLoan(s, {
        personId: team.fx.persons[key],
        kind: 'loan',
        principal,
        instalments,
        startMonth,
        purpose: 'Invented purpose for the test.',
      }),
    );

  /** Asked, approved and paid out on the day. */
  async function running(
    key: keyof PayrollTeam['fx']['persons'],
    principal: string,
    instalments: number,
  ): Promise<string> {
    const asked = await raise(key, principal, instalments, '2026-08-01');
    await decide(team.reviewer, asked.approvalRequestId);
    await as(payer, (s) =>
      disburseLoan(s, asked.id, { reference: 'NEFT-DEMO-R', paidOn: '2026-08-03' }),
    );
    return asked.id;
  }

  async function openRun(month: string): Promise<string> {
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month }),
    );
    await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    await as(preparer, (s) => sendForVerification(s, { runId: run.id }));
    const variance = await as(verifier, (s) => getVariance(s, { runId: run.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
    await as(verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(team.reviewer, (s) => approveRun(s, { runId: run.id }));
    return run.id;
  }
  const lock = (runId: string) => as(preparer, (s) => lockRun(s, { runId }));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLoansForTest(t);
    // The colleague read every staff role holds: approvals are handed over between colleagues only,
    // and the delegator and delegate below are logins with a role and no employment.
    await seedPeopleRequests(t.client.db, t.orgId);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WRL', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WRL', noBank: [] });
    const staff = (name: string, roleKey: string) =>
      createCompStaff(t, { name, roleKey }).then((x) => x.actor());
    preparer = await staff('Priya Preparer Demo-Review', 'payroll');
    verifier = await staff('Varun Verifier Demo-Review', 'payroll');
    payer = await staff('Pooja Payer Demo-Review', 'payroll');
  }, 600_000);

  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('5: after a leaver’s shortfall is written off, the exit month computes and locks, taking nothing', async () => {
    // ₹75,000 over 3: August's half-of-wages cap leaves part of the first instalment carried.
    const loanId = await running('dev', '7500000', 3);
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    await lock(await openRun('2026-08'));
    expect((await parts(loanId))[0]!.status).toBe('short');
    // Dev leaves on the last day of September; the balance is written off before that month is run.
    await db()
      .update(employments)
      .set({ endDate: '2026-09-30' })
      .where(eq(employments.id, team.employments.dev));
    loansNow = at('2026-10-01');
    const asked = await as(team.hr, (s) =>
      requestChange(s, loanId, { kind: 'write_off', reason: 'Left the company; not recoverable.' }),
    );
    await decide(team.reviewer, asked.approvalRequestId);
    await closeAttendancePeriod(t, team, {
      from: '2026-08-26',
      to: '2026-09-25',
      now: clock,
    });
    const runId = await openRun('2026-09');
    await lock(runId);
    const sheet = await as(preparer, (s) =>
      getPersonSheet(s, { runId, personId: team.fx.persons.dev }),
    );
    expect(
      sheet.sections.flatMap((x) => x.lines).filter((l) => l.code.includes('src.loans.')),
    ).toEqual([]);
    const total = (await ledger(loanId)).reduce((sum, r) => sum + r.amountPaise, 0n);
    expect(total).toBe(7_500_000n);
    expect((await db().select().from(loans).where(eq(loans.id, loanId)))[0]!.status).toBe('closed');
  }, 900_000);

  it('6: refuses the payout to the delegate who approved and to the one they approved for', async () => {
    // Two people of their own: one holds HR and payroll and hands approvals to the other.
    const delegator = await createCompStaff(t, {
      name: 'Devi Delegator Demo-Review',
      roleKey: 'hr_admin',
    });
    const delegate = await createCompStaff(t, {
      name: 'Dinesh Delegate Demo-Review',
      roleKey: 'payroll',
    });
    await t.client.pool.query(
      `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
       select $1, $2, r.id, 'all', '2024-04-01' from roles r where r.org_id = $1 and r.key = 'payroll'`,
      [t.orgId, delegator.id],
    );
    await as(await delegator.actor(), (s) =>
      createDelegation(s, {
        delegateId: delegate.id,
        startsOn: '2026-08-01',
        endsOn: '2027-03-31',
      }),
    );
    const asked = await raise('bala', '100000', 2, '2026-10-01');
    await decide(await delegate.actor(), asked.approvalRequestId);
    const [row] = await db().select().from(loans).where(eq(loans.id, asked.id));
    expect(row!.approvalPartyIds).toEqual(expect.arrayContaining([delegate.id, delegator.id]));
    for (const person of [delegator, delegate]) {
      await expect(
        as(await person.actor(), (s) =>
          disburseLoan(s, asked.id, { reference: 'NEFT-DEMO-6', paidOn: '2026-09-28' }),
        ),
      ).rejects.toMatchObject({ code: 'errors.loans.payerSeparate' });
      // The database says the same when the service is stepped around.
      await expect(
        db()
          .update(loans)
          .set({ status: 'disbursed', disbursedBy: person.id, disbursedOn: '2026-09-28' })
          .where(eq(loans.id, asked.id)),
      ).rejects.toThrow();
    }
  });

  it('7: refuses a borrower’s own request to pause their loan', async () => {
    loansNow = at('2026-08-03');
    const loanId = await running('lead', '120000', 3);
    // The borrower is given the right to ask for changes: it still is not theirs to ask.
    await t.client.pool.query(
      `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
       select $1, $2, r.id, 'all', '2024-04-01' from roles r where r.org_id = $1 and r.key = 'hr_admin'`,
      [t.orgId, team.managers.lead.userId],
    );
    const borrower = await loadActor(db(), { orgId: t.orgId, userId: team.managers.lead.userId! });
    await expect(
      as(borrower, (s) =>
        requestChange(s, loanId, { kind: 'pause', months: 2, reason: 'A month off, please.' }),
      ),
    ).rejects.toMatchObject({ code: 'errors.loans.ownLoan' });
    expect((await as(borrower, (s) => getLoan(s, loanId))).can.requestChange).toBe(false);
  });

  it('11: cannot record the same run taking from the same instalment twice', async () => {
    const [taken] = await db()
      .select()
      .from(loanRecoveries)
      .where(eq(loanRecoveries.kind, 'instalment'))
      .limit(1);
    expect(taken!.runId).not.toBeNull();
    const refused = await db()
      .insert(loanRecoveries)
      .values({
        orgId: taken!.orgId,
        loanId: taken!.loanId,
        instalmentId: taken!.instalmentId,
        runId: taken!.runId,
        kind: taken!.kind,
        amountPaise: 1n,
        onDate: taken!.onDate,
      })
      .then(
        () => 'stored',
        (error: { cause?: { message?: string }; message: string }) =>
          `${error.message} ${error.cause?.message ?? ''}`,
      );
    expect(refused).toContain('loan_recoveries_run_uq');
  });

  it('12: the run lock takes the loan before its instalments, as a change approval does', async () => {
    const [loan] = await db()
      .select()
      .from(loans)
      .where(and(eq(loans.personId, team.fx.persons.lead), eq(loans.status, 'disbursed')));
    clock = at('2026-10-28');
    await closeAttendancePeriod(t, team, {
      from: '2026-09-26',
      to: '2026-10-25',
      holidays: ['2026-10-02'],
      now: clock,
    });
    const runId = await openRun('2026-10');
    const holder = await t.client.pool.connect();
    const probe = await t.client.pool.connect();
    try {
      // Someone deciding a change holds the loan.
      await holder.query('begin');
      await holder.query('select id from loans where id = $1 for update', [loan!.id]);
      const locking = lock(runId);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      // Waiting for the loan, the run holds none of its instalments: no deadlock is possible.
      await probe.query('begin');
      await probe.query('select id from loan_instalments where loan_id = $1 for update nowait', [
        loan!.id,
      ]);
      await probe.query('rollback');
      await holder.query('commit');
      await locking;
    } finally {
      holder.release();
      probe.release();
    }
    expect((await parts(loan!.id)).every((x) => x.status !== 'scheduled')).toBe(true);
  }, 900_000);

  it('pattern: a closure asked on one balance is refused when the balance has moved', async () => {
    loansNow = at('2026-11-02');
    const asked = await raise('head', '300000', 3, '2026-11-01');
    await decide(team.reviewer, asked.approvalRequestId);
    await as(payer, (s) =>
      disburseLoan(s, asked.id, { reference: 'NEFT-DEMO-P', paidOn: '2026-11-02' }),
    );
    const change = await as(team.hr, (s) =>
      requestChange(s, asked.id, {
        kind: 'early_closure',
        reason: 'Repaid at the desk.',
        reference: 'CASH-RECEIPT-9',
      }),
    );
    const [loan] = await db().select().from(loans).where(eq(loans.id, asked.id));
    await db().insert(loanRecoveries).values({
      orgId: loan!.orgId,
      loanId: asked.id,
      kind: 'carried',
      amountPaise: 1000n,
      onDate: '2026-11-02',
    });
    await expect(decide(team.reviewer, change.approvalRequestId)).rejects.toMatchObject({
      code: 'errors.loans.balanceChanged',
    });
  });

  it('pattern: no loan is approved or paid out once the person has left', async () => {
    loansNow = at('2026-11-02');
    const approvedFirst = await raise('asha', '200000', 2, '2026-11-01');
    await decide(team.reviewer, approvedFirst.approvalRequestId);
    const waiting = await raise('asha', '100000', 1, '2026-11-01');
    await db()
      .update(employments)
      .set({ endDate: '2026-11-01' })
      .where(eq(employments.id, team.employments.asha));
    await expect(decide(team.reviewer, waiting.approvalRequestId)).rejects.toMatchObject({
      code: 'errors.loans.noEmployment',
    });
    await expect(
      as(payer, (s) =>
        disburseLoan(s, approvedFirst.id, { reference: 'NEFT-DEMO-Q', paidOn: '2026-11-02' }),
      ),
    ).rejects.toMatchObject({ code: 'errors.loans.noEmployment' });
  });
});
