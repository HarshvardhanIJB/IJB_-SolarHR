import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq } from '@solarhr/db/orm';
import { loanChanges, loanInstalments, loanRecoveries, loans } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  approveRequest,
  withScope,
  withdrawRequest,
  type Actor,
} from '@solarhr/core';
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
  lockRun,
  markReviewed,
  queueCompute,
  runComputeSweep,
  runPeopleLocked,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  workingDays,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  disburseLoan,
  getLoan,
  instalmentCode,
  listLoans,
  outstandingLoanBalance,
  raisablePeople,
  requestChange,
  requestLoan,
  setLoansClockOverride,
} from './index';
import { seedLoansForTest } from './testing';

/*
 * Loans and salary advances told as one story with a team of invented people under a prefix of its own:
 * asked for (by the person and by HR for them), approved by someone else, paid out by a third person,
 * then taken through real monthly payroll runs (August, September, October 2026) one instalment at a
 * time, with a shortfall that payroll carries and the ledger credits, a person left out of a run, a
 * pause, an early closure and a write-off, each approved by a separate user. Every date is fixed and
 * the clocks are pinned, so the tests pass at any hour and on any day.
 *
 *   A  lead   ₹10,000.01 over 3 (Aug, Sep, Oct): 3,33,333 paise twice and 3,33,335; taken in full each month
 *   B  dev    ₹36,000 advance over 3 (Aug, Sep, Oct); dev is absent the whole August period, so the first
 *             instalment is short, payroll carries it and the next run takes it with the second
 *   C  bala   ₹20,000 over 2 (Aug, Sep); left out of the August run, so September asks both
 *   D  asha   ₹40,000 over 4 (Aug to Nov); paused one month after August, closed early after October
 *   E  chetan ₹30,000 over 3 (Sep, Oct, Nov); written off after September
 *   F  head   ₹12,000 over 12 from December: asked for by the administrator (who then may not pay it out)
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));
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

const LOAN_LINE = 'src.loans.';

describe.skipIf(!gate.available)('loans and salary advances (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let payer: Actor;
  let hrExec: Actor;
  let candidate: Actor;
  const loan = {} as Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', string>;
  const request = {} as Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', string>;
  const runs = {} as Record<'aug' | 'sep' | 'oct', string>;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const person = (key: keyof PayrollTeam['fx']['persons']) => team.fx.persons[key];

  const instalmentsOf = (loanId: string) =>
    db()
      .select()
      .from(loanInstalments)
      .where(eq(loanInstalments.loanId, loanId))
      .orderBy(asc(loanInstalments.no));
  const recoveriesOf = (loanId: string) =>
    db()
      .select()
      .from(loanRecoveries)
      .where(eq(loanRecoveries.loanId, loanId))
      .orderBy(asc(loanRecoveries.onDate), asc(loanRecoveries.createdAt));
  const loanRow = async (loanId: string) =>
    (await db().select().from(loans).where(eq(loans.id, loanId)))[0]!;
  const sum = (rows: readonly { amountPaise: bigint }[]) =>
    rows.reduce((total, r) => total + r.amountPaise, 0n);

  /** The text of a refusal that came from a database guard (the driver wraps it, the cause names the guard). */
  const refusedByDatabase = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };
  const rejection = async (promise: PromiseLike<unknown>) => {
    try {
      await promise;
      return null;
    } catch (error) {
      return error as { code?: string; message: string };
    }
  };
  const decide = (actor: Actor, requestId: string) =>
    as(actor, (s) => approveRequest(s, requestId, { comment: null }, { now: clock }));

  /** The loan lines (both the instalment taken and the shortfall carried) of one person on a locked run. */
  const loanLines = async (runId: string, key: 'lead' | 'dev' | 'bala' | 'asha' | 'chetan') => {
    const sheet = await as(preparer, (s) => getPersonSheet(s, { runId, personId: person(key) }));
    return sheet.sections.flatMap((x) => x.lines).filter((l) => l.code.includes(LOAN_LINE));
  };

  /** One regular run from opening to lock, by different people as the stages require. */
  async function runMonth(month: string, exclude: string[] = []): Promise<string> {
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month }),
    );
    for (const personId of exclude)
      await as(preparer, (s) =>
        excludePerson(s, { runId: run.id, personId, reason: 'Left out of this run for the test.' }),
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

  const raise = (
    personId: string,
    terms: {
      principal: string;
      instalments: number;
      startMonth: string;
      kind?: 'loan' | 'advance';
    },
  ) =>
    as(team.hr, (s) =>
      requestLoan(s, {
        personId,
        kind: terms.kind ?? 'loan',
        principal: terms.principal,
        instalments: terms.instalments,
        startMonth: terms.startMonth,
        purpose: 'Invented purpose for the test.',
      }),
    );

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLoansForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WLN', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WLN', noBank: [] });
    const staff = (name: string, roleKey: string) =>
      createCompStaff(t, { name, roleKey }).then((x) => x.actor());
    preparer = await staff('Prema Preparer Demo-Loan', 'payroll');
    verifier = await staff('Vikram Verifier Demo-Loan', 'payroll');
    payer = await staff('Pavan Payer Demo-Loan', 'payroll');
    hrExec = await staff('Hema Executive Demo-Loan', 'hr_executive');
    candidate = await t.actor('candidate');
  }, 600_000);

  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  // ---------------------------------------------------------------------------------------------
  describe('asking', () => {
    it('is asked for by the person, with a schedule that adds up to the principal', async () => {
      const a = await as(team.managers.lead, (s) =>
        requestLoan(s, {
          kind: 'loan',
          principal: '1000001',
          instalments: 3,
          startMonth: '2026-08-01',
          purpose: 'Medical expenses in the family.',
        }),
      );
      loan.A = a.id;
      request.A = a.approvalRequestId;
      expect(a.serial).toMatch(/^LN-[0-9A-F]{8}$/);
      const row = await loanRow(a.id);
      expect(row).toMatchObject({
        status: 'requested',
        personId: person('lead'),
        principalPaise: 1_000_001n,
        instalmentCount: 3,
        startMonth: '2026-08-01',
        createdBy: team.managers.lead.userId,
      });
      const parts = await instalmentsOf(a.id);
      // Three equal instalments, the last taking the remainder: they add up to the paisa.
      expect(parts.map((p) => p.amountPaise)).toEqual([333_333n, 333_333n, 333_335n]);
      expect(parts.map((p) => p.dueMonth)).toEqual(['2026-08-01', '2026-09-01', '2026-10-01']);
      expect(sum(parts)).toBe(1_000_001n);
      expect(parts.every((p) => p.status === 'scheduled')).toBe(true);
      // The person sees it with everything still owed.
      const mine = await as(team.managers.lead, (s) => listLoans(s));
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        id: a.id,
        status: 'requested',
        principalPaise: '1000001',
        outstandingPaise: '1000001',
        carriedPaise: '0',
      });
    });

    it('is raised by HR on behalf of someone, an advance as well as a loan', async () => {
      const b = await raise(person('dev'), {
        principal: '3600000',
        instalments: 3,
        startMonth: '2026-08-01',
        kind: 'advance',
      });
      const c = await raise(person('bala'), {
        principal: '2000000',
        instalments: 2,
        startMonth: '2026-08-01',
      });
      const d = await raise(person('asha'), {
        principal: '4000000',
        instalments: 4,
        startMonth: '2026-08-01',
      });
      loan.B = b.id;
      loan.C = c.id;
      loan.D = d.id;
      request.B = b.approvalRequestId;
      request.C = c.approvalRequestId;
      request.D = d.approvalRequestId;
      expect(await loanRow(b.id)).toMatchObject({ kind: 'advance', createdBy: team.hr.userId });
      for (const id of [b.id, c.id, d.id]) {
        const parts = await instalmentsOf(id);
        expect(sum(parts)).toBe((await loanRow(id)).principalPaise);
      }
      // HR sees everyone's; the person sees only their own.
      expect((await as(team.hr, (s) => listLoans(s))).length).toBe(4);
      expect((await as(team.managers.lead, (s) => listLoans(s))).map((l) => l.id)).toEqual([
        loan.A,
      ]);
    });

    it('refuses terms that cannot be a loan, a start in the past and a request for someone else', async () => {
      const ask = (changes: Record<string, unknown>) =>
        as(team.managers.lead, (s) =>
          requestLoan(s, {
            kind: 'loan',
            principal: '1000000',
            instalments: 3,
            startMonth: '2026-08-01',
            purpose: 'Invented purpose for the test.',
            ...changes,
          } as Parameters<typeof requestLoan>[1]),
        );
      expect((await rejection(ask({ startMonth: '2026-07-01' })))?.code).toBe(
        'errors.loans.startMonth',
      );
      expect((await rejection(ask({ startMonth: '2026-08-15' })))?.code).toBe(
        'errors.loans.startMonth',
      );
      // Two paise cannot be three instalments; no instalments; a purpose too short.
      expect((await rejection(ask({ principal: '2' })))?.code).toBe('errors.loans.invalidTerms');
      expect((await rejection(ask({ instalments: 0 })))?.code).toBe('errors.loans.invalidTerms');
      expect((await rejection(ask({ instalments: 121 })))?.code).toBe('errors.loans.invalidTerms');
      expect((await rejection(ask({ purpose: 'no' })))?.code).toBe('errors.loans.invalidTerms');
      expect(await rejection(ask({ personId: person('asha') }))).toBeInstanceOf(AccessDeniedError);
      // Nothing was made by the refusals.
      expect((await as(team.hr, (s) => listLoans(s))).length).toBe(4);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('approval and payout by three different people', () => {
    it('cannot be approved by the person who asked, and is approved by someone else', async () => {
      // The maker of a request never decides it (the approval engine), whoever they are.
      expect(await rejection(decide(team.managers.lead, request.A))).not.toBeNull();
      expect((await rejection(decide(team.hr, request.B)))?.code).toBe(
        'errors.approvals.makerChecker',
      );
      expect((await loanRow(loan.A)).status).toBe('requested');
      expect((await loanRow(loan.B)).status).toBe('requested');
      for (const key of ['A', 'B', 'C', 'D'] as const) await decide(team.reviewer, request[key]);
      for (const key of ['A', 'B', 'C', 'D'] as const) {
        expect(await loanRow(loan[key])).toMatchObject({
          status: 'approved',
          approvedBy: team.reviewer.userId,
        });
      }
    });

    it('is not paid out by the person who asked or by anyone without the right, and the database agrees', async () => {
      // F: asked for by the administrator for the head, approved by the reviewer.
      const f = await as(team.admin, (s) =>
        requestLoan(s, {
          personId: person('head'),
          kind: 'loan',
          principal: '1200000',
          instalments: 12,
          startMonth: '2026-12-01',
          purpose: 'Invented purpose for the test.',
        }),
      );
      loan.F = f.id;
      request.F = f.approvalRequestId;
      await decide(team.reviewer, f.approvalRequestId);
      expect((await loanRow(f.id)).status).toBe('approved');

      const pay = (
        actor: Actor,
        id: string,
        over: Partial<{ reference: string; paidOn: string }> = {},
      ) =>
        as(actor, (s) =>
          disburseLoan(s, id, { reference: 'NEFT-DEMO-0001', paidOn: '2026-08-03', ...over }),
        );
      // The right to pay out is its own permission: HR does not hold it.
      expect(await rejection(pay(hrExec, f.id))).toBeInstanceOf(AccessDeniedError);
      expect(await rejection(pay(team.hr, f.id))).toBeInstanceOf(AccessDeniedError);
      // The administrator holds it but asked for this loan.
      expect((await rejection(pay(team.admin, f.id)))?.code).toBe('errors.loans.payerSeparate');
      // The service checks first; the database refuses the asker, the approver and a changed term on its own.
      const direct = (set: Partial<typeof loans.$inferInsert>) =>
        refusedByDatabase(db().update(loans).set(set).where(eq(loans.id, f.id)));
      expect(
        await direct({
          status: 'disbursed',
          disbursedBy: team.admin.userId,
          disbursedOn: '2026-08-03',
          disbursementReference: 'X',
        }),
      ).toMatch(/cannot pay it out/);
      expect(
        await direct({
          status: 'disbursed',
          disbursedBy: team.reviewer.userId,
          disbursedOn: '2026-08-03',
          disbursementReference: 'X',
        }),
      ).toMatch(/cannot pay it out/);
      expect(await direct({ principalPaise: 1n })).toMatch(/cannot be changed/);
      expect(await direct({ instalmentCount: 2 })).toMatch(/cannot be changed/);
      expect(await direct({ status: 'repaying' })).toMatch(/cannot move/);
      expect((await loanRow(f.id)).status).toBe('approved');

      // A reference and a date the day cannot contradict.
      expect((await rejection(pay(payer, f.id, { reference: 'x' })))?.code).toBe(
        'errors.loans.referenceRequired',
      );
      expect((await rejection(pay(payer, f.id, { paidOn: '2026-08-04' })))?.code).toBe(
        'errors.loans.paidOn',
      );
      // A loan not yet approved cannot be paid.
      const early = await raise(person('director'), {
        principal: '100000',
        instalments: 1,
        startMonth: '2026-08-01',
      });
      expect((await rejection(pay(payer, early.id)))?.code).toBe('errors.loans.notApproved');
      // Withdrawn by the one who asked: it never runs.
      await as(team.hr, (s) => withdrawRequest(s, early.approvalRequestId));
      expect((await loanRow(early.id)).status).toBe('withdrawn');

      const can = await as(payer, (s) => getLoan(s, f.id));
      expect(can.can.disburse).toBe(true);
      await pay(payer, f.id);
      for (const key of ['A', 'B', 'C', 'D'] as const)
        await pay(payer, loan[key], { reference: `NEFT-DEMO-${key}` });
      for (const key of ['A', 'B', 'C', 'D', 'F'] as const) {
        expect(await loanRow(loan[key])).toMatchObject({
          status: 'disbursed',
          disbursedBy: payer.userId,
          disbursedOn: '2026-08-03',
        });
      }
      // Paid once.
      expect((await rejection(pay(payer, loan.A)))?.code).toBe('errors.loans.notApproved');
      expect((await as(payer, (s) => getLoan(s, loan.A))).can.disburse).toBe(false);
    });

    it('refuses an approval of a schedule that does not add up to the principal, in the database', async () => {
      const [base] = await db().select().from(loans).where(eq(loans.id, loan.A));
      const [bad] = await db()
        .insert(loans)
        .values({
          orgId: base!.orgId,
          personId: base!.personId,
          employmentId: base!.employmentId,
          legalEntityId: base!.legalEntityId,
          departmentId: base!.departmentId,
          serial: 'LN-TESTONLY',
          kind: 'loan',
          purpose: 'A schedule that is short of the principal.',
          principalPaise: 100_000n,
          instalmentCount: 2,
          startMonth: '2027-06-01',
          createdBy: team.hr.userId,
        })
        .returning({ id: loans.id });
      await db().insert(loanInstalments).values({
        orgId: base!.orgId,
        loanId: bad!.id,
        no: 1,
        dueMonth: '2027-06-01',
        amountPaise: 50_000n,
      });
      expect(
        await refusedByDatabase(
          db().update(loans).set({ status: 'approved' }).where(eq(loans.id, bad!.id)),
        ),
      ).toMatch(/add up to its principal/);
      await db().delete(loanInstalments).where(eq(loanInstalments.loanId, bad!.id));
      await db().delete(loans).where(eq(loans.id, bad!.id));
    });

    it('says what is still owed, as of a date, only to someone who may read it', async () => {
      const owed = (who: Actor, key: keyof PayrollTeam['fx']['persons'], date: string) =>
        as(who, (s) => outstandingLoanBalance(s, person(key), date));
      // Before the money went out nothing is owed; the day it did, the whole principal is.
      expect((await owed(payer, 'lead', '2026-08-02')).totalPaise).toBe(0n);
      const lead = await owed(payer, 'lead', '2026-08-31');
      expect(lead.totalPaise).toBe(1_000_001n);
      expect(lead.loans).toEqual([
        expect.objectContaining({ loanId: loan.A, kind: 'loan', outstandingPaise: 1_000_001n }),
      ]);
      expect((await owed(payer, 'dev', '2026-08-31')).totalPaise).toBe(3_600_000n);
      expect((await owed(payer, 'head', '2026-11-30')).totalPaise).toBe(1_200_000n);
      expect((await owed(payer, 'director', '2026-11-30')).totalPaise).toBe(0n);
      expect(await rejection(owed(hrExec, 'lead', '2026-08-31'))).toBeInstanceOf(AccessDeniedError);
      expect(await rejection(owed(team.managers.lead, 'lead', '2026-08-31'))).toBeInstanceOf(
        AccessDeniedError,
      );
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('August: the first instalment, a shortfall and a person left out', () => {
    beforeAll(async () => {
      // Dev is absent on every working day of the attendance period: the pay is small, the instalment is not.
      const holidays = ['2026-08-15'];
      await closeAttendancePeriod(t, team, {
        from: '2026-07-26',
        to: '2026-08-25',
        absences: workingDays('2026-07-26', '2026-08-25', holidays).map((date) => ({
          person: 'dev' as const,
          date,
        })),
        holidays,
        now: clock,
      });
      runs.aug = await runMonth('2026-08', [person('bala')]);
    }, 900_000);

    it('takes the instalment in full from a person whose pay bears it, and shows it on the sheet', async () => {
      const [first, second, third] = await instalmentsOf(loan.A);
      expect(first).toMatchObject({
        status: 'recovered',
        recoveredPaise: 333_333n,
        carriedPaise: 0n,
        runId: runs.aug,
      });
      expect(second!.status).toBe('scheduled');
      expect(third!.status).toBe('scheduled');
      expect(await recoveriesOf(loan.A)).toEqual([
        expect.objectContaining({
          kind: 'instalment',
          amountPaise: 333_333n,
          onDate: '2026-08-31',
          runId: runs.aug,
          instalmentId: first!.id,
        }),
      ]);
      expect((await loanRow(loan.A)).status).toBe('repaying');
      const lines = await loanLines(runs.aug, 'lead');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        code: `recovery.src.loans.${instalmentCode(first!.id)}`,
        amount: '333333',
      });
      // What is owed has gone down by exactly that.
      const mine = await as(team.managers.lead, (s) => listLoans(s));
      expect(mine[0]!.outstandingPaise).toBe('666668');
      expect(
        (await as(payer, (s) => outstandingLoanBalance(s, person('lead'), '2026-08-31')))
          .totalPaise,
      ).toBe(666_668n);
    });

    it('takes one instalment of a loan a month, not the rest of it', async () => {
      const [first, second] = await instalmentsOf(loan.D);
      expect(first).toMatchObject({ status: 'recovered', recoveredPaise: 1_000_000n });
      expect(second!.status).toBe('scheduled');
      expect(sum(await recoveriesOf(loan.D))).toBe(1_000_000n);
      expect((await loanRow(loan.D)).status).toBe('repaying');
    });

    it('carries what net pay cannot bear, shows it, and never drops it', async () => {
      const [first, second] = await instalmentsOf(loan.B);
      expect(first!.status).toBe('short');
      expect(first!.recoveredPaise).toBeLessThan(1_200_000n);
      expect(first!.carriedPaise).toBeGreaterThan(0n);
      // The instalment is whole: what was taken and what is carried make it up.
      expect(first!.recoveredPaise + first!.carriedPaise).toBe(1_200_000n);
      expect(first!.runId).toBe(runs.aug);
      expect(second!.status).toBe('scheduled');
      // The ledger holds exactly what was taken (nothing at all when nothing could be).
      expect(sum(await recoveriesOf(loan.B))).toBe(first!.recoveredPaise);
      // Payroll carried the rest by its own rule, naming the instalment.
      const locked = await as(preparer, (s) => runPeopleLocked(s, { runId: runs.aug }));
      const dev = locked.find((p) => p.personId === person('dev'))!;
      expect(dev.carryForwards).toEqual([
        expect.objectContaining({
          code: `${LOAN_LINE}${instalmentCode(first!.id)}`,
          type: 'loan',
          amount: first!.carriedPaise.toString(),
        }),
      ]);
      // The screen shows it: the loan is repaying, with the shortfall beside it.
      const detail = await as(team.hr, (s) => getLoan(s, loan.B));
      expect(detail.status).toBe('repaying');
      expect(detail.carriedPaise).toBe(first!.carriedPaise.toString());
      expect(detail.instalments[0]).toMatchObject({
        status: 'short',
        carriedPaise: first!.carriedPaise.toString(),
      });
      expect(BigInt(detail.outstandingPaise)).toBe(3_600_000n - first!.recoveredPaise);
    });

    it('refuses to close early or write off a loan while a shortfall is carried', async () => {
      for (const kind of ['early_closure', 'write_off'] as const) {
        const outcome = await rejection(
          as(team.hr, (s) =>
            requestChange(s, loan.B, {
              kind,
              reason: 'The person is leaving the company.',
              reference: 'CASH-RECEIPT-1',
            }),
          ),
        );
        expect(outcome?.code).toBe('errors.loans.carriedPending');
      }
      expect(await db().select().from(loanChanges).where(eq(loanChanges.loanId, loan.B))).toEqual(
        [],
      );
    });

    it('leaves the instalment of a person left out of the run scheduled, and the loan not yet repaying', async () => {
      const parts = await instalmentsOf(loan.C);
      expect(parts.map((p) => p.status)).toEqual(['scheduled', 'scheduled']);
      expect(parts.every((p) => p.runId === null)).toBe(true);
      expect(await recoveriesOf(loan.C)).toEqual([]);
      expect((await loanRow(loan.C)).status).toBe('disbursed');
    });

    it('does not touch a loan that starts later, and a locked run’s instalment cannot be changed', async () => {
      expect((await instalmentsOf(loan.F)).every((p) => p.status === 'scheduled')).toBe(true);
      expect((await loanRow(loan.F)).status).toBe('disbursed');
      const [first, second] = await instalmentsOf(loan.A);
      expect(
        await refusedByDatabase(
          db()
            .update(loanInstalments)
            .set({ amountPaise: 1n })
            .where(eq(loanInstalments.id, first!.id)),
        ),
      ).toMatch(/keeps its amount/);
      expect(
        await refusedByDatabase(
          db()
            .update(loanInstalments)
            .set({ dueMonth: '2026-12-01' })
            .where(eq(loanInstalments.id, first!.id)),
        ),
      ).toMatch(/settled instalment/);
      expect(
        await refusedByDatabase(
          db()
            .update(loanInstalments)
            .set({ status: 'scheduled' })
            .where(eq(loanInstalments.id, first!.id)),
        ),
      ).toMatch(/settled instalment/);
      const [short] = await instalmentsOf(loan.B);
      expect(
        await refusedByDatabase(
          db()
            .update(loanInstalments)
            .set({ dueMonth: '2026-12-01' })
            .where(eq(loanInstalments.id, short!.id)),
        ),
      ).toMatch(/keeps its month and run/);
      expect(
        await refusedByDatabase(
          db()
            .update(loanInstalments)
            .set({ recoveredPaise: 3_000_000n })
            .where(eq(loanInstalments.id, second!.id)),
        ),
      ).toMatch(/beyond its amount/);
      // The ledger is append-only.
      const [row] = await recoveriesOf(loan.A);
      expect(
        await refusedByDatabase(
          db()
            .update(loanRecoveries)
            .set({ amountPaise: 1n })
            .where(eq(loanRecoveries.id, row!.id)),
        ),
      ).toMatch(/append-only/);
      expect(
        await refusedByDatabase(db().delete(loanRecoveries).where(eq(loanRecoveries.id, row!.id))),
      ).toMatch(/append-only/);
      expect(await recoveriesOf(loan.A)).toHaveLength(1);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a pause, approved by someone else', () => {
    it('moves the instalments still to come, not the one a locked run took', async () => {
      // Months are one to twelve; a pause needs its months; a second request waits for the first.
      expect(
        (
          await rejection(
            as(team.hr, (s) =>
              requestChange(s, loan.D, { kind: 'pause', months: 13, reason: 'Far too long.' }),
            ),
          )
        )?.code,
      ).toBe('errors.loans.invalidChange');
      expect(
        (
          await rejection(
            as(team.hr, (s) =>
              requestChange(s, loan.D, { kind: 'pause', reason: 'No months given.' }),
            ),
          )
        )?.code,
      ).toBe('errors.loans.invalidChange');
      const asked = await as(team.hr, (s) =>
        requestChange(s, loan.D, {
          kind: 'pause',
          months: 1,
          reason: 'Medical leave: skip September.',
        }),
      );
      expect(
        (
          await rejection(
            as(team.hr, (s) =>
              requestChange(s, loan.D, { kind: 'pause', months: 2, reason: 'A second request.' }),
            ),
          )
        )?.code,
      ).toBe('errors.loans.changePending');
      // The person who asked cannot approve it; nothing has moved.
      expect((await rejection(decide(team.hr, asked.approvalRequestId)))?.code).toBe(
        'errors.approvals.makerChecker',
      );
      expect((await instalmentsOf(loan.D)).map((p) => p.dueMonth.slice(0, 7))).toEqual([
        '2026-08',
        '2026-09',
        '2026-10',
        '2026-11',
      ]);
      await decide(team.reviewer, asked.approvalRequestId);
      expect(await instalmentsOf(loan.D)).toEqual([
        expect.objectContaining({ no: 1, dueMonth: '2026-08-01', status: 'recovered' }),
        expect.objectContaining({ no: 2, dueMonth: '2026-10-01', status: 'scheduled' }),
        expect.objectContaining({ no: 3, dueMonth: '2026-11-01', status: 'scheduled' }),
        expect.objectContaining({ no: 4, dueMonth: '2026-12-01', status: 'scheduled' }),
      ]);
      expect(
        (await db().select().from(loanChanges).where(eq(loanChanges.id, asked.id)))[0],
      ).toMatchObject({ status: 'approved', kind: 'pause', months: 1 });
      // Still the same schedule in total.
      expect(sum(await instalmentsOf(loan.D))).toBe(4_000_000n);
    });

    it('is asked for only by someone allowed to, about a loan that is running', async () => {
      const ask = (actor: Actor, id: string) =>
        as(actor, (s) =>
          requestChange(s, id, { kind: 'pause', months: 1, reason: 'A reason for the pause.' }),
        );
      expect(await rejection(ask(payer, loan.A))).toBeInstanceOf(AccessDeniedError);
      expect(await rejection(ask(hrExec, loan.A))).toBeInstanceOf(AccessDeniedError);
      expect(await rejection(ask(team.managers.lead, loan.A))).toBeInstanceOf(AccessDeniedError);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('September: the shortfall taken, a person back in, a new loan', () => {
    beforeAll(async () => {
      // E starts in September: asked for, approved and paid in the first days of it.
      loansNow = at('2026-09-02');
      const e = await raise(person('chetan'), {
        principal: '3000000',
        instalments: 3,
        startMonth: '2026-09-01',
      });
      loan.E = e.id;
      request.E = e.approvalRequestId;
      await decide(team.reviewer, e.approvalRequestId);
      await as(payer, (s) =>
        disburseLoan(s, e.id, { reference: 'NEFT-DEMO-E', paidOn: '2026-09-02' }),
      );
      await closeAttendancePeriod(t, team, {
        from: '2026-08-26',
        to: '2026-09-25',
        now: clock,
      });
      runs.sep = await runMonth('2026-09');
    }, 900_000);

    it('takes the carried shortfall with the next instalment and credits it to the right one', async () => {
      const [first, second, third] = await instalmentsOf(loan.B);
      expect(first).toMatchObject({
        status: 'recovered',
        recoveredPaise: 1_200_000n,
        carriedPaise: 0n,
        runId: runs.aug,
      });
      expect(second).toMatchObject({
        status: 'recovered',
        recoveredPaise: 1_200_000n,
        carriedPaise: 0n,
        runId: runs.sep,
      });
      expect(third!.status).toBe('scheduled');
      const ledger = await recoveriesOf(loan.B);
      const carried = ledger.filter((r) => r.kind === 'carried');
      expect(carried).toHaveLength(1);
      expect(carried[0]).toMatchObject({
        instalmentId: first!.id,
        runId: runs.sep,
        onDate: '2026-09-30',
      });
      // Everything taken so far, whichever way, is the two instalments: nothing lost, nothing twice.
      expect(sum(ledger)).toBe(2_400_000n);
      expect((await loanRow(loan.B)).status).toBe('repaying');
      const lines = await loanLines(runs.sep, 'dev');
      expect(lines.map((l) => l.code.split('.')[0]).sort()).toEqual(['carried', 'recovery']);
      expect((await as(team.hr, (s) => getLoan(s, loan.B))).carriedPaise).toBe('0');
    });

    it('asks a left-out person’s instalment again with the next, and the loan closes when nothing is owed', async () => {
      const parts = await instalmentsOf(loan.C);
      expect(parts.map((p) => p.status)).toEqual(['recovered', 'recovered']);
      expect(parts.every((p) => p.runId === runs.sep)).toBe(true);
      const lines = await loanLines(runs.sep, 'bala');
      expect(lines).toHaveLength(2);
      expect(lines.map((l) => l.amount)).toEqual(['1000000', '1000000']);
      expect(await loanRow(loan.C)).toMatchObject({
        status: 'closed',
        closeReason: 'repaid',
        closedOn: '2026-09-30',
      });
      expect(sum(await recoveriesOf(loan.C))).toBe(2_000_000n);
      const owed = (date: string) =>
        as(payer, (s) => outstandingLoanBalance(s, person('bala'), date));
      expect((await owed('2026-09-29')).totalPaise).toBe(2_000_000n);
      expect((await owed('2026-09-30')).totalPaise).toBe(0n);
    });

    it('takes the second instalment of A, leaves the paused loan alone and starts E', async () => {
      const a = await instalmentsOf(loan.A);
      expect(a.map((p) => p.status)).toEqual(['recovered', 'recovered', 'scheduled']);
      expect(a[1]!.runId).toBe(runs.sep);
      expect(a[1]!.recoveredPaise).toBe(333_333n);
      expect(sum(await recoveriesOf(loan.A))).toBe(666_666n);
      // D was paused past September: nothing for asha.
      expect(await loanLines(runs.sep, 'asha')).toEqual([]);
      expect((await instalmentsOf(loan.D)).map((p) => p.status)).toEqual([
        'recovered',
        'scheduled',
        'scheduled',
        'scheduled',
      ]);
      const e = await instalmentsOf(loan.E);
      expect(e[0]).toMatchObject({ status: 'recovered', recoveredPaise: 1_000_000n });
      expect((await loanRow(loan.E)).status).toBe('repaying');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a write-off, approved by someone else', () => {
    it('records what was written off, closes the loan and stops asking for it', async () => {
      loansNow = at('2026-10-05');
      const early = await rejection(
        as(team.hr, (s) =>
          requestChange(s, loan.E, {
            kind: 'early_closure',
            reason: 'Repaid in cash at the desk.',
          }),
        ),
      );
      // An early closure says how it was repaid.
      expect(early?.code).toBe('errors.loans.referenceRequired');
      const asked = await as(team.hr, (s) =>
        requestChange(s, loan.E, {
          kind: 'write_off',
          reason: 'The person could not repay after a family loss.',
        }),
      );
      expect((await rejection(decide(team.hr, asked.approvalRequestId)))?.code).toBe(
        'errors.approvals.makerChecker',
      );
      expect((await loanRow(loan.E)).status).toBe('repaying');
      await decide(team.reviewer, asked.approvalRequestId);
      expect(await loanRow(loan.E)).toMatchObject({
        status: 'closed',
        closeReason: 'written_off',
        closedOn: '2026-10-05',
      });
      const ledger = await recoveriesOf(loan.E);
      expect(ledger.map((r) => [r.kind, r.amountPaise, r.onDate])).toEqual([
        ['instalment', 1_000_000n, '2026-09-30'],
        ['write_off', 2_000_000n, '2026-10-05'],
      ]);
      expect(sum(ledger)).toBe(3_000_000n);
      expect((await instalmentsOf(loan.E)).map((p) => p.status)).toEqual([
        'recovered',
        'cancelled',
        'cancelled',
      ]);
      expect(
        (await db().select().from(loanChanges).where(eq(loanChanges.id, asked.id)))[0],
      ).toMatchObject({ status: 'approved', settledPaise: 2_000_000n });
      const owed = (date: string) =>
        as(payer, (s) => outstandingLoanBalance(s, person('chetan'), date));
      expect((await owed('2026-10-04')).totalPaise).toBe(2_000_000n);
      expect((await owed('2026-10-05')).totalPaise).toBe(0n);
      // A closed loan takes no further change.
      expect(
        (
          await rejection(
            as(team.hr, (s) =>
              requestChange(s, loan.E, { kind: 'pause', months: 1, reason: 'It is closed.' }),
            ),
          )
        )?.code,
      ).toBe('errors.loans.notRunning');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('October: the last instalments to exact zero', () => {
    beforeAll(async () => {
      clock = at('2026-10-28');
      await closeAttendancePeriod(t, team, {
        from: '2026-09-26',
        to: '2026-10-25',
        holidays: ['2026-10-02'],
        now: clock,
      });
      runs.oct = await runMonth('2026-10');
    }, 900_000);

    it('takes the last instalment of A and the last of B, and both are repaid to exactly zero', async () => {
      for (const key of ['A', 'B'] as const) {
        const parts = await instalmentsOf(loan[key]);
        expect(parts.every((p) => p.status === 'recovered' && p.carriedPaise === 0n)).toBe(true);
        expect(parts.at(-1)!.runId).toBe(runs.oct);
        const row = await loanRow(loan[key]);
        expect(row).toMatchObject({
          status: 'closed',
          closeReason: 'repaid',
          closedOn: '2026-10-31',
        });
        // Exact zero: the ledger is the principal, to the paisa, and so is the sum of the instalments.
        expect(sum(await recoveriesOf(loan[key]))).toBe(row.principalPaise);
        expect(parts.reduce((total, p) => total + p.recoveredPaise, 0n)).toBe(row.principalPaise);
        expect((await as(team.hr, (s) => getLoan(s, loan[key]))).outstandingPaise).toBe('0');
      }
      expect((await instalmentsOf(loan.A)).at(-1)!.recoveredPaise).toBe(333_335n);
      const owedA = (date: string) =>
        as(payer, (s) => outstandingLoanBalance(s, person('lead'), date));
      expect((await owedA('2026-10-30')).totalPaise).toBe(333_335n);
      expect((await owedA('2026-10-31')).totalPaise).toBe(0n);
      const lines = await loanLines(runs.oct, 'lead');
      expect(lines.map((l) => l.amount)).toEqual(['333335']);
      expect((await loanLines(runs.oct, 'dev')).map((l) => l.amount)).toEqual(['1200000']);
    });

    it('takes the paused loan’s next instalment in October and nothing for the written-off one', async () => {
      const d = await instalmentsOf(loan.D);
      expect(d.map((p) => p.status)).toEqual(['recovered', 'recovered', 'scheduled', 'scheduled']);
      expect(d[1]).toMatchObject({ runId: runs.oct, recoveredPaise: 1_000_000n });
      expect((await loanLines(runs.oct, 'asha')).map((l) => l.amount)).toEqual(['1000000']);
      expect(await loanLines(runs.oct, 'chetan')).toEqual([]);
      // F starts in December: still not asked.
      expect((await instalmentsOf(loan.F)).every((p) => p.status === 'scheduled')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('an early closure, approved by someone else', () => {
    it('settles the balance, cancels what is left and closes the loan', async () => {
      loansNow = at('2026-11-02');
      const asked = await as(team.hr, (s) =>
        requestChange(s, loan.D, {
          kind: 'early_closure',
          reason: 'The person repaid the rest at the desk.',
          reference: 'NEFT-REF-4471',
        }),
      );
      expect((await rejection(decide(team.hr, asked.approvalRequestId)))?.code).toBe(
        'errors.approvals.makerChecker',
      );
      await decide(team.reviewer, asked.approvalRequestId);
      expect(await loanRow(loan.D)).toMatchObject({
        status: 'closed',
        closeReason: 'early',
        closedOn: '2026-11-02',
      });
      const ledger = await recoveriesOf(loan.D);
      expect(ledger.map((r) => [r.kind, r.amountPaise])).toEqual([
        ['instalment', 1_000_000n],
        ['instalment', 1_000_000n],
        ['early_closure', 2_000_000n],
      ]);
      expect(sum(ledger)).toBe(4_000_000n);
      expect((await instalmentsOf(loan.D)).map((p) => p.status)).toEqual([
        'recovered',
        'recovered',
        'cancelled',
        'cancelled',
      ]);
      expect(
        (await db().select().from(loanChanges).where(eq(loanChanges.id, asked.id)))[0],
      ).toMatchObject({ status: 'approved', settledPaise: 2_000_000n, reference: 'NEFT-REF-4471' });
      const owed = (date: string) =>
        as(payer, (s) => outstandingLoanBalance(s, person('asha'), date));
      expect((await owed('2026-11-01')).totalPaise).toBe(2_000_000n);
      expect((await owed('2026-11-02')).totalPaise).toBe(0n);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('permissions and scope', () => {
    it('shows a person only their own loans, and others’ loans are not found', async () => {
      const lead = await as(team.managers.lead, (s) => listLoans(s));
      expect(lead.map((l) => l.id)).toEqual([loan.A]);
      // The head sees their own loan (F) and nobody else's.
      expect((await as(team.managers.head, (s) => listLoans(s))).map((l) => l.id)).toEqual([
        loan.F,
      ]);
      // The director sees only their own (one they withdrew).
      const director = await as(team.managers.director, (s) => listLoans(s));
      expect(director.every((l) => l.personId === person('director'))).toBe(true);
      // Asking for someone else's loan by name is the same as asking for one that does not exist.
      expect(await rejection(as(team.managers.lead, (s) => getLoan(s, loan.D)))).toBeInstanceOf(
        NotFoundError,
      );
      expect(
        await as(team.managers.lead, (s) => listLoans(s, { personId: person('asha') })),
      ).toEqual([]);
      // Their own, with its schedule, they may open.
      const own = await as(team.managers.lead, (s) => getLoan(s, loan.A));
      expect(own.instalments).toHaveLength(3);
      expect(own.can).toEqual({ disburse: false, requestChange: false });
      // Whoever reads loans in the whole organisation sees all of them.
      const everyone = await as(payer, (s) => listLoans(s));
      // (and the one that was withdrawn)
      expect(everyone.map((l) => l.id)).toEqual(
        expect.arrayContaining([loan.A, loan.B, loan.C, loan.D, loan.E, loan.F]),
      );
      expect(
        (await as(payer, (s) => listLoans(s, { status: 'closed' }))).map((l) => l.id).sort(),
      ).toEqual([loan.A, loan.B, loan.C, loan.D, loan.E].sort());
    });

    it('refuses every service to someone who holds none of its permissions', async () => {
      const refused = (work: Parameters<typeof withScope<unknown>>[2]) =>
        rejection(as(candidate, work));
      expect(await refused((s) => listLoans(s))).toBeInstanceOf(AccessDeniedError);
      expect(await refused((s) => getLoan(s, loan.A))).toBeInstanceOf(AccessDeniedError);
      expect(
        await refused((s) =>
          requestLoan(s, {
            kind: 'loan',
            principal: '100000',
            instalments: 1,
            startMonth: '2026-11-01',
            purpose: 'Invented purpose for the test.',
          }),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refused((s) =>
          requestLoan(s, {
            personId: person('lead'),
            kind: 'loan',
            principal: '100000',
            instalments: 1,
            startMonth: '2026-11-01',
            purpose: 'Invented purpose for the test.',
          }),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(await refused((s) => raisablePeople(s))).toBeInstanceOf(AccessDeniedError);
      expect(
        await refused((s) =>
          disburseLoan(s, loan.F, { reference: 'NEFT-X-1', paidOn: '2026-08-03' }),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refused((s) =>
          requestChange(s, loan.F, { kind: 'pause', months: 1, reason: 'Nothing allowed here.' }),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await refused((s) => outstandingLoanBalance(s, person('lead'), '2026-11-02')),
      ).toBeInstanceOf(AccessDeniedError);
    });

    it('lets only those who may raise a loan for someone choose the person, and a person only raise their own', async () => {
      expect(await rejection(as(team.managers.lead, (s) => raisablePeople(s)))).toBeInstanceOf(
        AccessDeniedError,
      );
      expect(
        await rejection(
          as(team.managers.lead, (s) =>
            requestLoan(s, {
              personId: person('asha'),
              kind: 'loan',
              principal: '100000',
              instalments: 1,
              startMonth: '2026-11-01',
              purpose: 'Invented purpose for the test.',
            }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      const people = await as(team.hr, (s) => raisablePeople(s));
      expect(people.map((p) => p.personId)).toEqual(
        expect.arrayContaining([person('lead'), person('asha'), person('dev')]),
      );
      expect(people.every((p) => p.fullName.length > 0)).toBe(true);
    });

    it('keeps the approval in the approvals engine: the request is about the person, the loan is theirs', async () => {
      const row = await loanRow(loan.A);
      expect(row.approvedBy).toBe(team.reviewer.userId);
      expect(row.createdBy).toBe(team.managers.lead.userId);
      expect(row.disbursedBy).toBe(payer.userId);
      // Three different people made, approved and paid the loan.
      expect(new Set([row.createdBy, row.approvedBy, row.disbursedBy]).size).toBe(3);
    });
  });
});
