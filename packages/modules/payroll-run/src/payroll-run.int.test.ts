import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, ne, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  legalEntities,
  orgs,
  payrollHolds,
  payrollRunPeople,
  payrollRuns,
  ruleFieldProvenance,
  ruleVersions,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  getFieldCipher,
  withScope,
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
import { proposePayAssignment } from '@solarhr/module-compensation';
import { proposeBankAccount } from '@solarhr/module-people';
import {
  payableDays,
  prepareClose,
  requestLateLossOfPay,
  requestReopen,
  setPeriodCloseClockOverride,
} from '@solarhr/module-period-close';
import {
  addOneOffPeople,
  createPayGroup,
  createRun,
  digestOfRun,
  excludePerson,
  getPersonSheet,
  getRun,
  getVariance,
  listAdjustmentTypes,
  listHolds,
  listRunPeople,
  listRuns,
  lockRun,
  previewPersonPay,
  registerOpeningPaySource,
  resetOpeningPaySource,
  markReviewed,
  queueCompute,
  recordPayment,
  registerPayrollInputSource,
  registerRunLockedHook,
  registerRunPaidHook,
  releasableHolds,
  replayStoredRun,
  requestAdjustment,
  requestHold,
  approveRun,
  resetPayrollInputSources,
  resetRunHooks,
  runChecks,
  runComputeSweep,
  runPeopleLocked,
  runSummary,
  selectRelease,
  sendBackRun,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
  addMonths,
} from './index';
import { computeEmployee, fromJson, salaryTaxCalculator } from '@solarhr/payroll';
import { clearRuleBookCache, reopenField, verifyField } from '@solarhr/module-rules';
import { computeLock } from './compute';
import { SEAL } from './constants';
import { loadEnv } from './gather';
import { fullMonthInput } from './pure';
import { loadReplayRows } from './stages';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from './testing';

/*
 * The monthly run told as one story with a team of invented people under a prefix of its own: a
 * closed attendance period (26 July to 25 August 2026), the preparer's checks, a hold and an adjustment
 * decided by another person, compute in the job, the people table and the calculation sheets, the
 * stages by different people, lock with replay, payment; then September: late loss of pay from period
 * close as arrears, year to date carried over, variance with its reasons, and a supplementary run that
 * releases the held person. Every date is fixed and the clocks are pinned, so the tests pass at any hour
 * and on any day. The statutory demo packs cover the months used here (tax year 2026-27, PF ceiling
 * change on 17 September, ESI rules to 20 November): keep new periods inside them.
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
};

const AUG = { month: '2026-08', from: '2026-08-01', to: '2026-08-31' };
const SEP = { month: '2026-09', from: '2026-09-01', to: '2026-09-30' };
const OCT = { month: '2026-10' };
const ASHA_ABSENT = '2026-08-12';
const BALA_OT = '2026-08-13';
const BALA_LATE_LOP = '2026-08-18'; // found after August closed
const BALA_ABSENT_SEP = '2026-09-02';

const T = (n: bigint | string) => BigInt(n);

describe.skipIf(!gate.available)('payroll run (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let approver: Actor;
  let hrExec: Actor;
  let otherEntity: Actor;
  let periodAug: string;
  let runId: string;
  let run2Id: string;
  let suppId: string;
  let octId: string;
  let periodOct: string;
  let devHoldId: string;
  let spotAward: string;
  const lockedEvents: string[] = [];
  const paidEvents: string[] = [];
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const rowsOf = (id: string) => as(preparer, (s) => listRunPeople(s, { runId: id }));
  const who = (rows: Awaited<ReturnType<typeof rowsOf>>, key: keyof PayrollTeam['fx']['names']) =>
    rows.find((r) => r.personName === team.fx.names[key])!;
  const approvalOf = async (entityType: string, entityId: string) =>
    (
      await db()
        .select()
        .from(approvalRequests)
        .where(
          and(eq(approvalRequests.entityType, entityType), eq(approvalRequests.entityId, entityId)),
        )
        .orderBy(desc(approvalRequests.createdAt))
    )[0]!;
  const decide = async (actor: Actor, entityType: string, entityId: string) => {
    const approval = await approvalOf(entityType, entityId);
    return as(actor, (s) => approveRequest(s, approval.id, { comment: null }, { now: clock }));
  };
  const compute = async (id: string) => {
    await as(preparer, (s) => queueCompute(s, { runId: id }, { now: clock }));
    const swept = await runComputeSweep(db(), { now: clock });
    expect(swept.failed).toBe(0);
    return as(preparer, (s) => getRun(s, { runId: id }));
  };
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
  const rejection = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return null;
    } catch (error) {
      return error as { code?: string; message: string };
    }
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    registerLeaveSeams();
    pin(true);
    resetRunHooks();
    registerRunLockedHook(async (_s, e) => void lockedEvents.push(`${e.kind}:${e.periodFrom}`));
    registerRunPaidHook(async (_s, e) => void paidEvents.push(`${e.kind}:${e.periodFrom}`));
    team = await createPayrollTeam(t, { prefix: 'WPR', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WPR', noBank: ['dev'] });
    preparer = await (
      await createCompStaff(t, { name: 'Prema Preparer Demo-Run', roleKey: 'payroll' })
    ).actor();
    verifier = await (
      await createCompStaff(t, { name: 'Vikram Verifier Demo-Run', roleKey: 'payroll' })
    ).actor();
    hrExec = await (
      await createCompStaff(t, { name: 'Hema Executive Demo-Run', roleKey: 'hr_executive' })
    ).actor();
    otherEntity = await (
      await createCompStaff(t, {
        name: 'Oma Other Demo-Run',
        roleKey: 'payroll',
        scope: { entity: 'DHE' },
      })
    ).actor();
    approver = team.reviewer;
    spotAward = (await as(preparer, (s) => listAdjustmentTypes(s))).find(
      (x) => x.key === 'spot_award',
    )!.id;
    periodAug = await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      absences: [{ person: 'asha', date: ASHA_ABSENT }],
      overtime: [{ person: 'bala', date: BALA_OT, out: '19:30' }],
      holidays: ['2026-08-15'],
      now: clock,
    });
  }, 600_000);
  afterAll(() => {
    pin(false);
    resetRunHooks();
    resetPayrollInputSources();
    return t?.drop();
  });

  // ---------------------------------------------------------------------------------------------
  describe('August: opening the run and the pre-run checks', () => {
    it('opens the run of the pay group with everyone employed in the pay month', async () => {
      const run = await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: AUG.month }),
      );
      runId = run.id;
      expect(run).toMatchObject({
        periodFrom: AUG.from,
        periodTo: AUG.to,
        payDate: AUG.to,
        status: 'draft',
        kind: 'regular',
      });
      // The pay month reads the attendance period that ends in it (26 July to 25 August).
      expect(run.attendancePeriodId).toBe(periodAug);
      const rows = await rowsOf(runId);
      expect(rows).toHaveLength(7);
      expect(rows.every((r) => r.state === 'included' && r.mode === 'full')).toBe(true);
      // One regular run per group and month.
      expect(
        (
          await rejection(
            as(preparer, (s) =>
              createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: AUG.month }),
            ),
          )
        )?.message,
      ).toBe('errors.payrollRun.runExists');
      expect(addMonths('2026-08', 1)).toBe(SEP.month);
    });

    it('lists the gaps in plain terms: no bank account, a pending adjustment, who joined', async () => {
      await as(preparer, (s) =>
        requestAdjustment(s, {
          runId,
          personId: team.fx.persons.bala,
          typeId: spotAward,
          amount: '500000',
          reason: 'Spot award for the commissioning.',
        }),
      );
      const checks = await as(preparer, (s) => runChecks(s, { runId }));
      const by = Object.fromEntries(checks.checks.map((c) => [c.key, c]));
      expect(by.incomplete_people!.items).toEqual([
        expect.objectContaining({ personName: team.fx.names.dev, detail: 'bankAccount' }),
      ]);
      expect(by.pending_adjustments!.items.map((i) => i.personName)).toEqual([team.fx.names.bala]);
      expect(by.joiners!.items.map((i) => i.personName)).toEqual([team.fx.names.chetan]);
      expect(by.not_computed!.severity).toBe('blocking');
      expect(by.pending_adjustments!.link).toEqual({ kind: 'adjustments' });
      expect(checks.canSend).toBe(false);
    });

    it('does not let the maker approve their own adjustment', async () => {
      const [adjustment] = await db()
        .select()
        .from((await import('@solarhr/db')).payrollAdjustments);
      const approval = await approvalOf('payroll.adjustment', adjustment!.id);
      const error = await rejection(
        as(preparer, (s) => approveRequest(s, approval.id, { comment: null })),
      );
      expect(error).toBeInstanceOf(AccessDeniedError);
    });

    it('lets a second person approve the adjustment, which clears that check', async () => {
      const [adjustment] = await db()
        .select()
        .from((await import('@solarhr/db')).payrollAdjustments);
      await decide(approver, 'payroll.adjustment', adjustment!.id);
      const checks = await as(preparer, (s) => runChecks(s, { runId }));
      expect(checks.checks.find((c) => c.key === 'pending_adjustments')).toBeUndefined();
    });

    it('holds the person with no bank account, with a reason another person approves', async () => {
      const hold = await as(preparer, (s) =>
        requestHold(s, {
          runId,
          personId: team.fx.persons.dev,
          reason: 'Bank account awaited from the employee.',
        }),
      );
      devHoldId = hold.id;
      let checks = await as(preparer, (s) => runChecks(s, { runId }));
      expect(
        checks.checks.find((c) => c.key === 'pending_holds')!.items.map((i) => i.personName),
      ).toEqual([team.fx.names.dev]);
      expect(
        await rejection(
          as(preparer, (s) => approveRequest(s, '00000000-0000-4000-8000-000000000000')),
        ),
      ).not.toBeNull();
      const approval = await approvalOf('payroll.hold', hold.id);
      expect(
        await rejection(as(preparer, (s) => approveRequest(s, approval.id, { comment: null }))),
      ).toBeInstanceOf(AccessDeniedError);
      await decide(approver, 'payroll.hold', hold.id);
      expect(who(await rowsOf(runId), 'dev')).toMatchObject({
        state: 'held',
        reason: 'Bank account awaited from the employee.',
      });
      // Held, the person no longer blocks; the run still shows them.
      checks = await as(preparer, (s) => runChecks(s, { runId }));
      expect(checks.checks.find((c) => c.key === 'incomplete_people')).toBeUndefined();
      expect(checks.checks.find((c) => c.key === 'pending_holds')).toBeUndefined();
      expect((await as(preparer, (s) => listHolds(s, { runId })))[0]).toMatchObject({
        status: 'approved',
        personName: team.fx.names.dev,
      });
    });

    it('leaves a person out with a reason, and puts them back', async () => {
      await as(preparer, (s) =>
        excludePerson(s, {
          runId,
          personId: team.fx.persons.director,
          reason: 'Paid by the parent company.',
        }),
      );
      expect(who(await rowsOf(runId), 'director').state).toBe('excluded');
      const { includePerson } = await import('./index');
      await as(preparer, (s) => includePerson(s, { runId, personId: team.fx.persons.director }));
      expect(who(await rowsOf(runId), 'director').state).toBe('included');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('August: compute and the calculation sheets', () => {
    it('computes in the job, reporting progress, and stores sealed inputs and results', async () => {
      const queued = await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
      expect(queued.computeState).toBe('queued');
      expect(
        (await rejection(as(preparer, (s) => queueCompute(s, { runId }, { now: clock }))))?.message,
      ).toBe('errors.payrollRun.computing');
      // A worker claims the run and dies: once the claim is old the next sweep takes it back.
      const claimed = (age: string) =>
        db().execute(
          sql`update payroll_runs set compute_state = 'running', updated_at = now() - ${age}::interval where id = ${runId}`,
        );
      const computeOf = async () => (await as(preparer, (s) => getRun(s, { runId }))).compute;
      await claimed('0 minutes');
      expect((await runComputeSweep(db(), { now: clock })).computed).toBe(0);
      // An old claim whose compute still runs (it holds the lock) is left alone.
      await claimed('11 minutes');
      await db().transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(${computeLock(runId)})`);
        expect((await runComputeSweep(db(), { now: clock })).computed).toBe(0);
        expect((await computeOf()).state).toBe('running');
      });
      expect((await runComputeSweep(db(), { now: clock })).computed).toBe(1);
      // Left a second time without anyone asking again: failed, and not tried again.
      await claimed('11 minutes');
      expect((await runComputeSweep(db(), { now: clock })).computed).toBe(0);
      expect(await computeOf()).toMatchObject({
        state: 'failed',
        error: 'errors.payrollRun.computeStopped',
      });
      // HR asks again, and it is computed.
      await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
      expect((await runComputeSweep(db(), { now: clock })).computed).toBe(1);
      const done = await as(preparer, (s) => getRun(s, { runId }));
      expect(done.compute).toMatchObject({ state: 'done', error: null, done: 7, total: 7 });
      expect(done.stale).toEqual([]);
      // Salary data is sealed at rest: no figure in any plain column.
      const raw = await db()
        .select()
        .from(payrollRunPeople)
        .where(eq(payrollRunPeople.runId, runId));
      const figures = (await rowsOf(runId))
        .flatMap((r) => [r.gross, r.net, r.deductions])
        .filter((x): x is string => !!x && x.length > 4);
      expect(figures.length).toBeGreaterThan(10);
      for (const r of raw) {
        expect(r.inputEnc).toMatch(/^v1\./);
        expect(r.resultEnc).toMatch(/^v1\./);
        const plain = JSON.stringify({ ...r, inputEnc: '', resultEnc: '', extrasEnc: '' });
        for (const figure of figures) expect(plain).not.toContain(figure);
      }
      const [row] = await db().select().from(payrollRuns).where(eq(payrollRuns.id, runId));
      expect(row!.totalsEnc).toMatch(/^v1\./);
    });

    it('shows the people: pay, loss of pay, a joiner, overtime and an adjustment, a held person', async () => {
      const rows = await rowsOf(runId);
      for (const r of rows) expect(r.resultStatus).toBe('ok');
      expect(who(rows, 'asha').flags).toContain('loss_of_pay');
      expect(who(rows, 'chetan').flags).toContain('joined');
      expect(who(rows, 'bala').flags).toEqual(expect.arrayContaining(['overtime', 'adjustment']));
      expect(who(rows, 'dev')).toMatchObject({ state: 'held', payNet: '0' });
      expect(who(rows, 'dev').flags).toContain('held');
      expect(T(who(rows, 'dev').net!)).toBeGreaterThan(0n);
    });

    it('says once, on the run and by name, which rules are not yet verified; no person carries the chip', async () => {
      const rows = await rowsOf(runId);
      for (const r of rows) expect(r.flags).not.toContain('unverified');
      const checks = await as(preparer, (s) => runChecks(s, { runId }));
      const unverified = checks.checks.find((c) => c.key === 'unverified_rules')!;
      expect(unverified.count).toBeGreaterThan(0);
      expect(unverified.rules.length).toBeGreaterThan(0);
      for (const name of unverified.rules) expect(name).not.toMatch(/[_.]/);
      // The sheet keeps its note.
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: who(rows, 'asha').personId }),
      );
      expect(sheet.issues.some((i) => i.code === 'RULE_UNVERIFIED')).toBe(true);
    });

    it('blocks a run on unverified rules only where the organisation requires verified rules (a real site)', async () => {
      const off = await as(preparer, (s) => runChecks(s, { runId }));
      expect(off.checks.find((c) => c.key === 'unverified_rules')!.severity).toBe('warning');
      await db()
        .update(orgs)
        .set({ requireVerifiedRules: true })
        .where(eq(orgs.id, preparer.orgId));
      try {
        const on = await as(preparer, (s) => runChecks(s, { runId }));
        const check = on.checks.find((c) => c.key === 'unverified_rules')!;
        expect(check.severity).toBe('blocking');
        expect(check.rules.length).toBeGreaterThan(0);
        expect(on.canSend).toBe(false);
      } finally {
        await db()
          .update(orgs)
          .set({ requireVerifiedRules: false })
          .where(eq(orgs.id, preparer.orgId));
      }
    });

    it('explains a part-month: days payable of days in the month, and the pay for them', async () => {
      const rows = await rowsOf(runId);
      const asha = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: who(rows, 'asha').personId }),
      );
      expect(asha.time).toMatchObject({ lopDays: '1', payableDays: '30', basisDays: '31' });
      const basic = asha.sections
        .find((s) => s.section === 'earnings')!
        .lines.find((l) => l.label === 'Basic')!;
      expect(basic.sentence).toEqual({ key: 'prorated', params: { payable: '30', basis: '31' } });
      expect(basic.explain.length).toBeGreaterThan(0);
      expect(basic.explain[0]!.steps.length).toBeGreaterThan(0);
      expect(asha.attendance).toMatchObject({
        from: '2026-07-26',
        to: '2026-08-25',
        inSnapshot: true,
      });
      const chetan = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: who(rows, 'chetan').personId }),
      );
      expect(chetan.time).toMatchObject({
        employedFrom: '2026-08-10',
        employedDays: '22',
        payableDays: '22',
      });
      // Nothing on the sheet reads as a key.
      const everyLabel = chetan.sections.flatMap((s) => s.lines.map((l) => l.label)).join(' ');
      expect(everyLabel).not.toMatch(/payroll\.|payrollRun\.|\.line\./);
    });

    it('prices overtime from the statutory formula and shows how', async () => {
      const rows = await rowsOf(runId);
      const bala = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: who(rows, 'bala').personId }),
      );
      const ot = bala.sections.flatMap((s) => s.lines).find((l) => l.label === 'Overtime')!;
      expect(T(ot.amount)).toBeGreaterThan(0n);
      expect(bala.priced[0]!.explain.length).toBeGreaterThan(0);
      expect(bala.adjustments).toEqual([
        expect.objectContaining({ label: 'Spot award', amount: '500000' }),
      ]);
      expect(
        bala.sections
          .flatMap((s) => s.lines)
          .some((l) => l.label === 'Spot award' && l.amount === '500000'),
      ).toBe(true);
    });

    it('prices overtime from the ordinary monthly wage: a part month does not lower the rate', async () => {
      const [row] = await db().select().from(payrollRuns).where(eq(payrollRuns.id, runId));
      const stored = await as(preparer, (s) => loadReplayRows(s, runId));
      const rows = await rowsOf(runId);
      const bala = stored.find((r) => r.personId === who(rows, 'bala').personId)!.input!;
      const env = await as(preparer, (s) => loadEnv(s, row!, { withSnapshot: false }));
      const wageOf = (input: typeof bala) =>
        computeEmployee(env.book, input, { taxCalculator: salaryTaxCalculator }).facts.wageBases?.[
          'ordinary_rate_wage'
        ];
      const monthly = wageOf(fullMonthInput(bala));
      expect(monthly).toBeGreaterThan(0n);
      // The same person and pay, but joined on the 10th with four days of loss of pay.
      const partMonth = {
        ...bala,
        employment: { joiningDate: '2026-08-10' },
        salary: bala.salary.map((v, i) => (i === 0 ? { ...v, effectiveFrom: '2026-08-10' } : v)),
        time: { ...bala.time, lopDays: '4' },
        oneOffEarnings: [],
      };
      expect(wageOf(partMonth)!).toBeLessThan(monthly!);
      expect(wageOf(fullMonthInput(partMonth))).toBe(monthly);
      // What the sheet shows: the full monthly wage went into the formula.
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: who(rows, 'bala').personId }),
      );
      const rupees = (Number(monthly) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
      expect(sheet.priced[0]!.explain.join('\n')).toContain(`ordinary_monthly_wage = ₹${rupees}`);
    });

    it('explains income tax with the tax sheet, for the person whose pay is taxed', async () => {
      const rows = await rowsOf(runId);
      const director = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: who(rows, 'director').personId }),
      );
      const tds = director.sections
        .flatMap((s) => s.lines)
        .find((l) => l.label === 'Income tax (TDS)')!;
      expect(T(tds.amount)).toBeGreaterThan(0n);
      expect(director.tax).toMatchObject({ regime: { applied: 'new' } });
      expect(director.tax!.regimes).toHaveLength(2);
      expect(director.tax!.tds.lines.length).toBeGreaterThan(0);
      expect(director.tax!.regimes[0]!.lines.every((l) => !/^tax\.sheet\./.test(l.label))).toBe(
        true,
      );
    });

    it('has totals equal to the sum of the people, to the paisa', async () => {
      const detail = await as(preparer, (s) => getRun(s, { runId }));
      const rows = await rowsOf(runId);
      const sum = (pick: (r: (typeof rows)[number]) => string | null) =>
        rows.reduce((a, r) => a + T(pick(r) ?? '0'), 0n);
      const totals = detail.totals!;
      expect(T(totals.gross)).toBe(sum((r) => r.gross));
      expect(T(totals.deductions)).toBe(sum((r) => r.deductions));
      expect(T(totals.net)).toBe(sum((r) => r.net));
      expect(T(totals.employerCost)).toBe(sum((r) => r.employerCost));
      expect(T(totals.payNet)).toBe(sum((r) => r.payNet));
      expect(T(totals.net)).toBe(T(totals.gross) - T(totals.deductions));
      expect(T(totals.heldNet)).toBe(T(who(rows, 'dev').net!));
      // And each person's lines add up to their totals.
      for (const r of rows) {
        const sheet = await as(preparer, (s) => getPersonSheet(s, { runId, personId: r.personId }));
        const lines = sheet.sections.flatMap((s) => s.lines);
        const gross = lines
          .filter((l) => l.effect === 'earning')
          .reduce((a, l) => a + T(l.amount), 0n);
        const deductions = lines
          .filter((l) => l.effect === 'deduction')
          .reduce((a, l) => a + T(l.amount), 0n);
        const employer = lines
          .filter((l) => l.effect === 'employer')
          .reduce((a, l) => a + T(l.amount), 0n);
        expect(T(sheet.totals.gross)).toBe(gross);
        expect(T(sheet.totals.deductions)).toBe(deductions);
        expect(T(sheet.totals.net)).toBe(gross - deductions);
        expect(T(sheet.totals.employerContributions)).toBe(employer);
      }
    });

    it('replays identical from the stored inputs and pins', async () => {
      const [row] = await db().select().from(payrollRuns).where(eq(payrollRuns.id, runId));
      const replay = await as(preparer, (s) => replayStoredRun(s, row!));
      expect(replay).toEqual({ identical: true, differing: [], establishmentsIdentical: true });
    });

    it('marks the run stale, and says why, when an approved adjustment arrives after compute', async () => {
      const rows = await rowsOf(runId);
      const adj = await as(preparer, (s) =>
        requestAdjustment(s, {
          runId,
          personId: who(rows, 'asha').personId,
          typeId: spotAward,
          amount: '100000',
          reason: 'Attendance award for August.',
        }),
      );
      // Pending is not stale yet (it does not count) but it blocks.
      let detail = await as(preparer, (s) => getRun(s, { runId }));
      expect(detail.stale).toEqual([]);
      await decide(approver, 'payroll.adjustment', adj.id);
      detail = await as(preparer, (s) => getRun(s, { runId }));
      expect(detail.stale.map((x) => x.reason)).toEqual(['adjustment_changed']);
      const checks = await as(preparer, (s) => runChecks(s, { runId }));
      expect(checks.checks.find((c) => c.key === 'stale')!.severity).toBe('blocking');
      expect(
        (await rejection(as(preparer, (s) => sendForVerification(s, { runId }))))?.message,
      ).toBe('errors.payrollRun.blockingChecks');
      detail = await compute(runId);
      expect(detail.stale).toEqual([]);
      const asha = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: who(rows, 'asha').personId }),
      );
      expect(asha.sections.flatMap((s) => s.lines).some((l) => l.label === 'Spot award')).toBe(
        true,
      );
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('August: the stages, by different people', () => {
    it('is sent for checking by the preparer, who cannot verify it', async () => {
      const sent = await as(preparer, (s) => sendForVerification(s, { runId }));
      expect(sent.status).toBe('verifying');
      expect(await rejection(as(preparer, (s) => verifyRun(s, { runId })))).toBeInstanceOf(
        AccessDeniedError,
      );
      // Nothing changes in a run that is with the verifier.
      expect((await rejection(as(preparer, (s) => queueCompute(s, { runId }))))?.message).toBe(
        'errors.payrollRun.notDraft',
      );
      expect(
        (
          await rejection(
            as(preparer, (s) =>
              excludePerson(s, {
                runId,
                personId: team.fx.persons.lead,
                reason: 'Trying to leave out.',
              }),
            ),
          )
        )?.message,
      ).toBe('errors.payrollRun.notDraft');
    });

    it('can be sent back to draft with the comment, and sent on again', async () => {
      const back = await as(verifier, (s) =>
        sendBackRun(s, { runId, comment: 'Please check Bala’s overtime once more.' }),
      );
      expect(back).toMatchObject({
        status: 'draft',
        sentBackComment: 'Please check Bala’s overtime once more.',
      });
      expect((await as(preparer, (s) => getRun(s, { runId }))).sentBack).toContain('overtime');
      await as(preparer, (s) => sendForVerification(s, { runId }));
    });

    it('is verified by a second person; the same person cannot also approve', async () => {
      const verified = await as(verifier, (s) => verifyRun(s, { runId }));
      expect(verified.status).toBe('approving');
      expect(await rejection(as(verifier, (s) => approveRun(s, { runId })))).toBeInstanceOf(
        AccessDeniedError,
      );
      expect(await rejection(as(preparer, (s) => approveRun(s, { runId })))).toBeInstanceOf(
        AccessDeniedError,
      );
    });

    it('is approved by a third person, who cannot lock it; the preparer may', async () => {
      const approved = await as(approver, (s) => approveRun(s, { runId }));
      expect(approved.status).toBe('approved');
      expect(await rejection(as(approver, (s) => lockRun(s, { runId })))).toBeInstanceOf(
        AccessDeniedError,
      );
    });

    it('locks after replaying identically, marks the attendance snapshot used and refuses reopening', async () => {
      const locked = await as(preparer, (s) => lockRun(s, { runId }));
      expect(locked).toMatchObject({ status: 'locked', lockedBy: preparer.userId });
      expect(locked.lockedDigest).toMatch(/\S{20,}/);
      expect(lockedEvents).toEqual(['regular:2026-08-01']);
      const snap = await as(team.hr, (s) => payableDays(s, { periodId: periodAug }));
      expect(snap.usedBy.map((u) => u.reference)).toEqual([`payroll-run:${runId}`]);
      expect(
        (
          await rejection(
            as(team.hr, (s) =>
              requestReopen(
                s,
                { periodId: periodAug, reason: 'A correction after payroll.' },
                { now: clock },
              ),
            ),
          )
        )?.message,
      ).toBe('errors.periodClose.snapshotUsed');
      expect(await as(preparer, (s) => digestOfRun(s, runId))).toBe(locked.lockedDigest);
      // Pins recorded for the run.
      const { getPin } = await import('@solarhr/module-rules');
      const pin = await as(team.hr, (s) => getPin(s, 'payroll.run', runId));
      expect(pin).not.toBeNull();
    });

    it('pays someone already paid here as before where no opening figures are entered', async () => {
      // August is locked and the director was employed long before it, with nothing on record for
      // April to July: a site that runs payroll and brings nothing in.
      const september = () =>
        as(preparer, (s) =>
          previewPersonPay(s, {
            payGroupId: team.payGroupId,
            month: '2026-09',
            personId: team.fx.persons.director,
          }),
        );
      resetOpeningPaySource();
      const without = await september();
      registerOpeningPaySource({
        coverage: async (_s, query) => new Map(query.personIds.map((id) => [id, []])),
        months: async () => new Map(),
        monthsBetween: async () => [],
      });
      try {
        const withSource = await september();
        expect(withSource.problems).toEqual([]);
        // The same pay, tax figures and history into the engine, and the same signature.
        expect(withSource.input).toEqual(without.input);
        expect(withSource.signature).toBe(without.signature);
      } finally {
        resetOpeningPaySource();
      }
    });

    it('never changes after lock: not by compute, not by a decision, not by a direct update', async () => {
      expect((await rejection(as(preparer, (s) => queueCompute(s, { runId }))))?.message).toBe(
        'errors.payrollRun.notDraft',
      );
      expect(
        (
          await rejection(
            as(preparer, (s) =>
              requestHold(s, {
                runId,
                personId: team.fx.persons.lead,
                reason: 'Too late to hold.',
              }),
            ),
          )
        )?.message,
      ).toBe('errors.payrollRun.notDraft');
      // Even the table owner, by a direct update, is refused by the database.
      expect(
        await refusedByDatabase(
          db()
            .update(payrollRunPeople)
            .set({ reason: 'changed' })
            .where(eq(payrollRunPeople.runId, runId)),
        ),
      ).toMatch(/cannot be changed/);
      expect(
        await refusedByDatabase(
          db().update(payrollRuns).set({ totalsEnc: 'x' }).where(eq(payrollRuns.id, runId)),
        ),
      ).toMatch(/cannot be changed/);
      expect(
        await refusedByDatabase(
          db().delete(payrollRunPeople).where(eq(payrollRunPeople.runId, runId)),
        ),
      ).toMatch(/cannot be changed/);
      expect(
        await refusedByDatabase(
          as(preparer, (s) =>
            s.tx
              .update(payrollRunPeople)
              .set({ resultEnc: 'x' })
              .where(eq(payrollRunPeople.runId, runId)),
          ),
        ),
      ).toMatch(/cannot be changed/);
      expect(
        await refusedByDatabase(
          db().update(payrollRuns).set({ status: 'draft' }).where(eq(payrollRuns.id, runId)),
        ),
      ).toMatch(/cannot be changed/);
    });

    it('is paid by someone who did not lock it, with the date and the bank reference', async () => {
      expect(
        await rejection(
          as(preparer, (s) =>
            recordPayment(
              s,
              { runId, paidOn: '2026-08-31', bankReference: 'UTR-DEMO-0001' },
              { now: clock },
            ),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        (
          await rejection(
            as(verifier, (s) =>
              recordPayment(
                s,
                { runId, paidOn: '2026-10-31', bankReference: 'UTR-DEMO-0001' },
                { now: clock },
              ),
            ),
          )
        )?.message,
      ).toBe('errors.payrollRun.paidInFuture');
      const paid = await as(verifier, (s) =>
        recordPayment(
          s,
          { runId, paidOn: '2026-08-31', bankReference: 'UTR-DEMO-0001' },
          { now: clock },
        ),
      );
      expect(paid).toMatchObject({
        status: 'paid',
        paidBy: verifier.userId,
        paidOn: '2026-08-31',
        bankReference: 'UTR-DEMO-0001',
      });
      expect(paidEvents).toEqual(['regular:2026-08-01']);
      // Paid is as frozen as locked.
      expect(
        await refusedByDatabase(
          db().update(payrollRuns).set({ bankReference: 'other' }).where(eq(payrollRuns.id, runId)),
        ),
      ).toMatch(/cannot be changed/);
    });

    it('gives later packages the summary and every person’s lines, with the paise adding up', async () => {
      const summary = await as(preparer, (s) => runSummary(s, { runId }));
      expect(summary).toMatchObject({
        kind: 'regular',
        status: 'paid',
        periodFrom: AUG.from,
        payDate: AUG.to,
      });
      expect(summary.paid).toEqual({ on: '2026-08-31', reference: 'UTR-DEMO-0001' });
      const people = await as(preparer, (s) => runPeopleLocked(s, { runId }));
      expect(people).toHaveLength(7);
      expect(people.reduce((a, p) => a + T(p.payNet), 0n)).toBe(T(summary.totals.payNet));
      for (const p of people) {
        const gross = p.lines
          .filter((l) => l.effect === 'earning')
          .reduce((a, l) => a + T(l.amount), 0n);
        expect(T(p.totals.gross)).toBe(gross);
        expect(p.versionIds.length).toBeGreaterThan(0);
        expect(p.lines.every((l) => l.code.length > 0 && l.labelKey.length > 0)).toBe(true);
      }
      expect(people.find((p) => p.personId === team.fx.persons.director)!.taxSheet).not.toBeNull();
      expect(people.find((p) => p.personId === team.fx.persons.dev)).toMatchObject({
        state: 'held',
        paidHere: false,
        payNet: '0',
      });
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('who sees what', () => {
    it('gives a person without the result right no figure from any read', async () => {
      const rows = await as(hrExec, (s) => listRunPeople(s, { runId }));
      expect(rows).toHaveLength(7);
      for (const r of rows)
        expect([r.gross, r.deductions, r.net, r.employerCost, r.payNet]).toEqual([
          null,
          null,
          null,
          null,
          null,
        ]);
      expect((await as(hrExec, (s) => getRun(s, { runId }))).totals).toBeNull();
      expect((await as(hrExec, (s) => listRuns(s)))[0]!.totals).toBeNull();
      expect(
        await rejection(
          as(hrExec, (s) => getPersonSheet(s, { runId, personId: team.fx.persons.asha })),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(await rejection(as(hrExec, (s) => getVariance(s, { runId })))).toBeInstanceOf(
        AccessDeniedError,
      );
      expect(await rejection(as(hrExec, (s) => runSummary(s, { runId })))).toBeInstanceOf(
        AccessDeniedError,
      );
      expect(await rejection(as(hrExec, (s) => runPeopleLocked(s, { runId })))).toBeInstanceOf(
        AccessDeniedError,
      );
      expect(await rejection(as(hrExec, (s) => queueCompute(s, { runId })))).toBeInstanceOf(
        AccessDeniedError,
      );
      // Adjustment amounts are figures too.
      const { listAdjustments } = await import('./index');
      for (const a of await as(hrExec, (s) => listAdjustments(s, { runId })))
        expect(a.amount).toBeNull();
    });

    it('gives the statutory facts of a locked run without opening any calculation sheet, with one audit entry and no value', async () => {
      const { runStatutoryFacts } = await import('./index');
      const { auditLog } = await import('@solarhr/db');
      const { eq } = await import('@solarhr/db/orm');
      const entries = () => t.client.db.select().from(auditLog).where(eq(auditLog.entityId, runId));
      const opened = (await entries()).filter((e) => e.action === 'payroll.result.opened').length;
      const before = (await entries()).filter(
        (e) => e.action === 'payroll.result.statutory_facts_read',
      ).length;
      const facts = await as(preparer, (s) => runStatutoryFacts(s, { runId }));
      expect(facts).toHaveLength(7);
      const asha = facts.find((f) => f.personId === team.fx.persons.asha)!;
      expect(asha).toMatchObject({ state: 'included', workState: 'MH' });
      expect(asha.pfWage).toMatch(/^\d+$/);
      expect(BigInt(asha.contributionWage!)).toBeLessThanOrEqual(BigInt(asha.pfWage!));
      expect(asha.payableDays).toBeTruthy();
      const after = await entries();
      // One entry for the call, carrying the count and nothing else; no sheet was opened.
      const mine = after.filter((e) => e.action === 'payroll.result.statutory_facts_read');
      expect(mine).toHaveLength(before + 1);
      expect(mine.at(-1)!.metadata).toMatchObject({ people: 7 });
      expect(after.filter((e) => e.action === 'payroll.result.opened')).toHaveLength(opened);
      // Without the result right, or outside the run's legal entity, nothing is given.
      expect(await rejection(as(hrExec, (s) => runStatutoryFacts(s, { runId })))).toBeInstanceOf(
        AccessDeniedError,
      );
      expect(await rejection(as(otherEntity, (s) => runStatutoryFacts(s, { runId })))).toBeTruthy();
    });

    it('confines a payroll officer to the legal entity they are scoped to', async () => {
      expect(await as(otherEntity, (s) => listRuns(s))).toEqual([]);
      expect(await rejection(as(otherEntity, (s) => getRun(s, { runId })))).toBeTruthy();
      expect(await rejection(as(otherEntity, (s) => listRunPeople(s, { runId })))).toBeTruthy();
      expect(
        await rejection(
          as(otherEntity, (s) =>
            createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: SEP.month }),
          ),
        ),
      ).toBeTruthy();
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('September: late loss of pay, year to date and variance', () => {
    beforeAll(async () => {
      // Found after August closed: Bala was absent on the 18th (raised and approved inside September's attendance period).
      clock = at('2026-09-10');
      const row = await as(team.hr, (s) =>
        requestLateLossOfPay(
          s,
          {
            personId: team.fx.persons.bala,
            workDate: BALA_LATE_LOP,
            milliDays: 1000,
            reason: 'Absence found after payroll.',
          },
          { now: clock },
        ),
      );
      await decide(approver, 'period_close.adjustment', row.id);
      // September closes; the employee who lacked a bank account has one now.
      clock = at('2026-09-28');
      await closeAttendancePeriod(t, team, {
        from: '2026-08-26',
        to: '2026-09-25',
        absences: [{ person: 'bala', date: BALA_ABSENT_SEP }],
        now: clock,
      });
      await as(team.hr, (s) =>
        proposeBankAccount(s, team.fx.persons.dev, {
          accountHolderName: team.fx.names.dev,
          bankName: 'Demo Bank',
          ifsc: 'DEMO0000001',
          accountType: 'savings',
          accountNumber: '500009900099',
          effectiveFrom: '2026-01-01',
        }),
      );
    }, 300_000);

    it('names August as a period the pay group locked, for each of its members (tax months)', async () => {
      const { taxMonthFactsOf } = await import('./gather');
      const facts = await as(preparer, (s) =>
        taxMonthFactsOf(s, { periodFrom: SEP.from }, { start: '2026-04-01', end: '2027-03-31' }, [
          team.fx.persons.bala,
          team.fx.persons.dev,
        ]),
      );
      // Dev was held in August: still a member of August's run (the held row is his month's record).
      expect(facts.get(team.fx.persons.bala)?.groupLockedPeriods).toEqual([AUG.from]);
      expect(facts.get(team.fx.persons.dev)?.groupLockedPeriods).toEqual([AUG.from]);
    });

    it('opens September only after August is locked, and finds the loss of pay period close handed over', async () => {
      const run = await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: SEP.month }),
      );
      run2Id = run.id;
      expect(run).toMatchObject({ periodFrom: SEP.from, periodTo: SEP.to, payDate: SEP.to });
      const checks = await as(preparer, (s) => runChecks(s, { runId: run2Id }));
      expect(checks.checks.find((c) => c.key === 'incomplete_people')).toBeUndefined();
    });

    it('computes with arrears for the late loss of pay, and the year to date from August', async () => {
      const detail = await compute(run2Id);
      expect(detail.compute.state).toBe('done');
      const rows = await rowsOf(run2Id);
      for (const r of rows) expect(r.resultStatus).toBe('ok');
      expect(who(rows, 'bala').flags).toEqual(
        expect.arrayContaining(['late_loss_of_pay', 'loss_of_pay']),
      );
      expect(who(rows, 'bala').flags).not.toContain('arrears');
      const bala = await as(preparer, (s) =>
        getPersonSheet(s, { runId: run2Id, personId: who(rows, 'bala').personId }),
      );
      expect(bala.sections.find((s) => s.section === 'arrears')).toBeUndefined();
      const lateSection = bala.sections.find((s) => s.section === 'late_loss_of_pay')!;
      expect(lateSection.heading).toBe('Late loss of pay');
      const arrears = lateSection.lines;
      expect(arrears.length).toBeGreaterThan(0);
      expect(arrears.every((l) => T(l.amount) < 0n)).toBe(true);
      expect(arrears[0]!.label).toMatch(/^Late loss of pay for August 2026: /);
      expect(arrears[0]!.sentence).toEqual({ key: 'lateLop', params: { period: 'August 2026' } });
      // The stored input carries the late loss of pay against August (the pay period of the 26 July to 25 August cycle).
      const stored = await as(preparer, (s) => loadReplayRows(s, run2Id));
      const balaInput = stored.find((r) => r.personId === team.fx.persons.bala)!.input!;
      expect(balaInput.time.lateLop).toEqual([{ periodFrom: AUG.from, days: '1' }]);
      expect(balaInput.history.map((h) => h.input.period.from)).toEqual([AUG.from]);
      // Year to date comes from the locked August run.
      const augRows = await as(preparer, (s) => runPeopleLocked(s, { runId }));
      const dirAug = augRows.find((r) => r.personId === team.fx.persons.director)!;
      const dirInput = stored.find((r) => r.personId === team.fx.persons.director)!.input!;
      const tdsAug = T(dirAug.lines.find((l) => l.code === 'tds')!.amount);
      expect(dirInput.tax.ytdTds).toBe(tdsAug);
      expect(dirInput.tax.ytdTaxableSalary).toBe(
        T(
          (
            dirAug.taxSheet as { monthRecord: { taxableSalary: string } }
          ).monthRecord.taxableSalary.toString(),
        ),
      );
      expect(dirInput.tax.details?.months?.map((m) => m.periodFrom)).toEqual([AUG.from]);
      expect(dirInput.ytd.professionalTax).toBe(
        T(dirAug.lines.find((l) => l.code === 'pt.employee')?.amount ?? '0'),
      );
    });

    it('shows the variance against August with the reasons, and a threshold from data', async () => {
      const variance = await as(preparer, (s) => getVariance(s, { runId: run2Id }));
      expect(variance.available).toBe(true);
      expect(variance.previousPeriodFrom).toBe(AUG.from);
      expect(variance.thresholds).toEqual({ percentBp: '1000', amount: '500000' });
      const byName = (key: 'bala' | 'asha' | 'chetan') =>
        variance.people.find((p) => p.personId === team.fx.persons[key])!;
      expect(byName('bala').reasons).toEqual(
        expect.arrayContaining(['loss_of_pay', 'late_loss_of_pay']),
      );
      expect(byName('bala').reasons).not.toContain('arrears');
      // Asha was absent in August and not in September; Chetan joined in August, no longer "joined".
      expect(byName('asha').reasons).toContain('previous_loss_of_pay');
      expect(byName('asha').reasons).not.toContain('loss_of_pay');
      expect(byName('chetan').reasons).not.toContain('joined');
      // His August was a part month, and that is named; the rule that changed is named with its day.
      expect(byName('chetan').reasons).toContain('previous_joined');
      expect(byName('chetan').rules).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: expect.stringContaining('Provident fund'),
            from: '2026-09-17',
          }),
        ]),
      );
      for (const person of variance.people)
        for (const rule of person.rules) expect(rule.name).not.toMatch(/[_.]/);
      // Dev was held in August and is paid in September: the change is shown, not hidden.
      expect(variance.totals.net.current).not.toBe(variance.totals.net.previous);
      expect(variance.flagged).toBeGreaterThan(0);
      expect(variance.unreviewed).toBe(variance.flagged);
    });

    it('is sent for checking; the verifier must mark the flagged people as looked at first', async () => {
      await as(preparer, (s) => sendForVerification(s, { runId: run2Id }));
      // September is written as every screen writes it.
      expect((await approvalOf('payroll.run_verification', run2Id)).title).toContain('Sept 2026');
      expect((await rejection(as(verifier, (s) => verifyRun(s, { runId: run2Id }))))?.message).toBe(
        'errors.payrollRun.flaggedNotReviewed',
      );
      const variance = await as(verifier, (s) => getVariance(s, { runId: run2Id }));
      const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
      // Only flagged people can be marked, and not by the preparer.
      expect(
        await rejection(
          as(preparer, (s) => markReviewed(s, { runId: run2Id, personIds: flagged })),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await as(verifier, (s) =>
          markReviewed(s, { runId: run2Id, personIds: [...flagged, team.fx.persons.lead] }),
        ),
      ).toBe(flagged.length);
      expect((await as(verifier, (s) => getVariance(s, { runId: run2Id }))).unreviewed).toBe(0);
      expect((await as(verifier, (s) => verifyRun(s, { runId: run2Id }))).status).toBe('approving');
    });

    it('is approved, locked by the preparer and paid by someone else; the second run follows the first', async () => {
      await as(approver, (s) => approveRun(s, { runId: run2Id }));
      const locked = await as(preparer, (s) => lockRun(s, { runId: run2Id }));
      expect(locked.status).toBe('locked');
      await as(verifier, (s) =>
        recordPayment(
          s,
          { runId: run2Id, paidOn: '2026-09-28', bankReference: 'UTR-DEMO-0002' },
          { now: clock },
        ),
      );
      expect((await as(preparer, (s) => getRun(s, { runId: run2Id }))).status).toBe('paid');
      expect(lockedEvents).toEqual(['regular:2026-08-01', 'regular:2026-09-01']);
      const replay = await as(preparer, (s) => replayStoredRun(s, locked));
      expect(replay.identical).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a supplementary run for August', () => {
    it('releases the held person, pays a late adjustment and takes one input source, through the same stages', async () => {
      // A later package's source plugs in through one seam.
      registerPayrollInputSource({
        key: 'fake_loans',
        label: 'Staff loans',
        load: async (_s, { people }) =>
          new Map(
            people
              .filter((p) => p.personId === team.fx.persons.bala)
              .map((p) => [
                p.personId,
                [
                  {
                    code: 'loan_1',
                    label: 'Loan instalment',
                    kind: 'recovery' as const,
                    amount: 100_000n,
                    recoveryType: 'loan',
                  },
                ],
              ]),
          ),
      });
      const holds = await as(preparer, (s) => releasableHolds(s, { payGroupId: team.payGroupId }));
      expect(holds.map((h) => [h.id, h.personName])).toEqual([[devHoldId, team.fx.names.dev]]);
      const supp = await as(preparer, (s) =>
        createRun(s, {
          payGroupId: team.payGroupId,
          kind: 'supplementary',
          month: AUG.month,
          label: 'Released hold and late award',
          payDate: '2026-09-28',
        }),
      );
      suppId = supp.id;
      expect(supp).toMatchObject({
        kind: 'supplementary',
        periodFrom: AUG.from,
        payDate: '2026-09-28',
      });
      // Everyone was in August's run: nobody is "missed", so the run starts empty.
      expect(await rowsOf(suppId)).toEqual([]);
      await as(preparer, (s) => selectRelease(s, { runId: suppId, holdId: devHoldId }));
      // A row that releases held pay is never left out: the lock would mark the hold released while
      // nothing paid it (WP-37 review 7; the same holds when the release is added to a person's own row).
      expect(
        (
          await rejection(
            as(preparer, (s) =>
              excludePerson(s, {
                runId: suppId,
                personId: team.fx.persons.dev,
                reason: 'Leave the release out.',
              }),
            ),
          )
        )?.message,
      ).toBe('errors.payrollRun.releaseNotExcluded');
      expect(await addOneOff(supp.id)).toBe(1);
      const rows = await rowsOf(suppId);
      expect(rows.map((r) => [r.personName, r.mode]).sort()).toEqual(
        [
          [team.fx.names.bala, 'one_off'],
          [team.fx.names.dev, 'release'],
        ].sort(),
      );
      const bala = who(rows, 'bala');
      await as(preparer, (s) =>
        requestAdjustment(s, {
          runId: suppId,
          personId: bala.personId,
          typeId: spotAward,
          amount: '300000',
          reason: 'Award approved after August closed.',
        }),
      );
      const adj = await db()
        .select()
        .from((await import('@solarhr/db')).payrollAdjustments)
        .where(eq((await import('@solarhr/db')).payrollAdjustments.runId, suppId));
      await decide(approver, 'payroll.adjustment', adj[0]!.id);
      const detail = await compute(suppId);
      expect(detail.compute.state).toBe('done');
      const after = await rowsOf(suppId);
      // The held person's August net is paid here, calculated once (in August, with its statutory deductions and tax).
      const devAug = (await as(preparer, (s) => runPeopleLocked(s, { runId }))).find(
        (p) => p.personId === team.fx.persons.dev,
      )!;
      expect(who(after, 'dev')).toMatchObject({ mode: 'release', releasesHold: true });
      expect(T(detail.totals!.releasedNet)).toBe(T(devAug.totals.net));
      expect(T(detail.totals!.payNet)).toBe(T(devAug.totals.net) + T(who(after, 'bala').net!));
      // Bala's one-off: the engine gets the earlier locked results as history and year to date; no salary is paid twice.
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId: suppId, personId: bala.personId }),
      );
      expect(sheet.time).toMatchObject({ lopDays: '31', payableDays: '0' });
      const lines = sheet.sections.flatMap((s) => s.lines);
      expect(lines.find((l) => l.label === 'Spot award')!.amount).toBe('300000');
      expect(lines.find((l) => l.label === 'Basic')?.amount ?? '0').toBe('0');
      expect(sheet.sources).toEqual([
        {
          key: 'fake_loans',
          label: 'Staff loans',
          items: [{ label: 'Loan instalment', kind: 'recovery', amount: '100000' }],
        },
      ]);
      expect(lines.find((l) => l.label === 'Loan instalment')!.amount).toBe('100000');
      const stored = await as(preparer, (s) => loadReplayRows(s, suppId));
      const balaIn = stored.find((r) => r.personId === bala.personId)!.input!;
      // Year to date includes August and September; professional tax is not deducted again.
      expect(balaIn.tax.ytdTaxableSalary).toBeGreaterThan(0n);
      expect(balaIn.statutory.professionalTax.exempt).toBe(true);
      expect(lines.some((l) => l.label === 'Professional tax' && l.amount !== '0')).toBe(false);
    });

    it('goes through the stages and releases the hold when it locks', async () => {
      await as(preparer, (s) => sendForVerification(s, { runId: suppId }));
      await as(verifier, (s) => verifyRun(s, { runId: suppId }));
      await as(approver, (s) => approveRun(s, { runId: suppId }));
      const locked = await as(preparer, (s) => lockRun(s, { runId: suppId }));
      expect(locked.status).toBe('locked');
      expect(lockedEvents).toContain('supplementary:2026-08-01');
      expect(
        (await db().select().from(payrollHolds).where(eq(payrollHolds.id, devHoldId)))[0],
      ).toMatchObject({ status: 'released', releasedInRunId: suppId });
      expect(
        await as(preparer, (s) => releasableHolds(s, { payGroupId: team.payGroupId })),
      ).toEqual([]);
      const people = await as(preparer, (s) => runPeopleLocked(s, { runId: suppId }));
      const dev = people.find((p) => p.personId === team.fx.persons.dev)!;
      expect(dev).toMatchObject({ mode: 'release', paidHere: true });
      expect(T(dev.payNet)).toBeGreaterThan(0n);
      // A later package can tell held, released and paid apart, and by what date.
      const devAugust = (await as(preparer, (s) => runPeopleLocked(s, { runId }))).find(
        (p) => p.personId === team.fx.persons.dev,
      )!;
      expect(T(devAugust.heldNet)).toBeGreaterThan(0n);
      expect(devAugust).toMatchObject({ paidHere: false, payNet: '0', paidOn: '2026-08-31' });
      expect(devAugust.releasedIn).toEqual({ runId: suppId, paidOn: null });
      expect(dev).toMatchObject({
        ownNet: '0',
        heldNet: '0',
        releasedNet: devAugust.heldNet,
        releasedFrom: expect.objectContaining({ runId, periodFrom: '2026-08-01' }),
        paidOn: null,
        releasedIn: null,
      });
      const replay = await as(preparer, (s) => replayStoredRun(s, locked));
      expect(replay.identical).toBe(true);
      resetPayrollInputSources();
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('off-cycle and a stale run after a reopened attendance period', () => {
    it('makes an off-cycle run for chosen people and refuses an empty choice or an unknown person', async () => {
      const run = await as(preparer, (s) =>
        createRun(s, {
          payGroupId: team.payGroupId,
          kind: 'off_cycle',
          label: 'Diwali award',
          payDate: '2026-09-29',
          personIds: [team.fx.persons.asha, team.fx.persons.lead],
        }),
      );
      expect(run).toMatchObject({
        kind: 'off_cycle',
        periodFrom: '2026-09-29',
        periodTo: '2026-09-29',
        attendancePeriodId: null,
      });
      expect((await rowsOf(run.id)).every((r) => r.mode === 'one_off')).toBe(true);
      expect(
        await rejection(
          as(preparer, (s) =>
            createRun(s, {
              payGroupId: team.payGroupId,
              kind: 'off_cycle',
              label: 'Nobody',
              payDate: '2026-09-29',
              personIds: [],
            }),
          ),
        ),
      ).toBeTruthy();
      expect(
        await rejection(
          as(preparer, (s) =>
            createRun(s, {
              payGroupId: team.payGroupId,
              kind: 'off_cycle',
              label: 'Outsider',
              payDate: '2026-09-29',
              personIds: ['00000000-0000-4000-8000-000000000009'],
            }),
          ),
        ),
      ).toBeTruthy();
      const { cancelRun } = await import('./index');
      await as(preparer, (s) => cancelRun(s, { runId: run.id }));
      expect((await as(preparer, (s) => getRun(s, { runId: run.id }))).status).toBe('cancelled');
    });

    it('needs the earlier run to be locked before the next month opens, and the attendance period closed before compute', async () => {
      const run = await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: OCT.month }),
      );
      octId = run.id;
      expect(
        (await rejection(as(preparer, (s) => queueCompute(s, { runId: octId }))))?.message,
      ).toBe('errors.payrollRun.attendanceNotClosed');
      const checks = await as(preparer, (s) => runChecks(s, { runId: octId }));
      expect(checks.checks.find((c) => c.key === 'attendance_open')!.link).toMatchObject({
        kind: 'attendance_period',
      });
      expect(
        (
          await rejection(
            as(preparer, (s) =>
              createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-11' }),
            ),
          )
        )?.message,
      ).toBe('errors.payrollRun.earlierRunOpen');
    });

    it('is marked stale when a pay assignment changes after compute, naming the person', async () => {
      clock = at('2026-10-28');
      periodOct = await closeAttendancePeriod(t, team, {
        from: '2026-09-26',
        to: '2026-10-25',
        holidays: ['2026-10-02'],
        now: clock,
      });
      const done = await compute(octId);
      expect(done.compute.state).toBe('done');
      expect(done.stale).toEqual([]);
      const pay = await as(team.hr, (s) =>
        proposePayAssignment(s, team.employments.lead, {
          annualPay: '190000000',
          effectiveFrom: '2026-10-01',
          reason: 'revision',
          note: 'Annual revision.',
        }),
      );
      await as(team.reviewer, (s) => approveRequest(s, pay.approvalRequestId));
      const after = await as(preparer, (s) => getRun(s, { runId: octId }));
      expect(after.stale).toEqual([
        { reason: 'pay_changed', people: [{ id: team.fx.persons.lead, name: team.fx.names.lead }] },
      ]);
      expect(
        (await rejection(as(preparer, (s) => sendForVerification(s, { runId: octId }))))?.message,
      ).toBe('errors.payrollRun.blockingChecks');
      expect((await compute(octId)).stale).toEqual([]);
    });

    it('is marked stale when its attendance period is reopened, and again when it closes as a new version', async () => {
      const reopen = await as(team.hr, (s) =>
        requestReopen(
          s,
          { periodId: periodOct, reason: 'A correction before payroll.' },
          { now: clock },
        ),
      );
      await decide(approver, 'period_close.reopen', reopen.id);
      let detail = await as(preparer, (s) => getRun(s, { runId: octId }));
      expect(detail.stale.map((x) => x.reason)).toContain('period_reopened');
      let checks = await as(preparer, (s) => runChecks(s, { runId: octId }));
      expect(checks.checks.find((c) => c.key === 'attendance_reopened')!.severity).toBe('blocking');
      expect(
        (await rejection(as(preparer, (s) => queueCompute(s, { runId: octId }))))?.message,
      ).toBe('errors.payrollRun.attendanceNotClosed');
      // HR closes it again: the snapshot is a new version, so the run is stale for that reason.
      const request = await as(team.hr, (s) =>
        prepareClose(s, { periodId: periodOct }, { now: clock }),
      );
      await decide(approver, 'period_close.close', request.id);
      detail = await as(preparer, (s) => getRun(s, { runId: octId }));
      expect(detail.stale.map((x) => x.reason)).toEqual(['snapshot_changed']);
      checks = await as(preparer, (s) => runChecks(s, { runId: octId }));
      expect(checks.checks.find((c) => c.key === 'attendance_reopened')).toBeDefined();
      detail = await compute(octId);
      expect(detail.stale).toEqual([]);
      expect(detail.attendance).toMatchObject({ version: 2, status: 'closed' });
      expect(
        (await as(preparer, (s) => runChecks(s, { runId: octId }))).checks.find(
          (c) => c.key === 'attendance_reopened',
        ),
      ).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a rule value reopened after a run was sent (a real site)', () => {
    let runOne: string;

    const STAND_IN = 'whole_version';
    const strict = (on: boolean) =>
      db().update(orgs).set({ requireVerifiedRules: on }).where(eq(orgs.id, t.orgId));
    /** Every value signed off, as a real site has them before it sends a run. */
    const verifyAll = async () => {
      await db()
        .update(ruleFieldProvenance)
        .set({ verification: 'verified', verifiedBy: team.admin.userId, verifiedAt: new Date() })
        .where(eq(ruleFieldProvenance.orgId, t.orgId));
      // The demo's company policies were seeded with nothing to sign. A real site's values are entered
      // in the studio and each has its sign-off, so these get one to stand for it.
      await db().execute(
        sql`insert into rule_field_provenance (org_id, version_id, field, value_hash, verification, verified_by, verified_at) select v.org_id, v.id, ${STAND_IN}, 'test', 'verified', ${team.admin.userId}::uuid, now() from rule_versions v where v.org_id = ${t.orgId}::uuid and v.status = 'approved' and not exists (select 1 from rule_field_provenance p where p.version_id = v.id)`,
      );
      await db().execute(
        sql`update rule_versions v set verified = true where v.org_id = ${t.orgId}::uuid and v.status = 'approved' and exists (select 1 from rule_field_provenance p where p.version_id = v.id)`,
      );
      clearRuleBookCache(t.orgId);
    };
    /** The rule versions a computed run used. */
    const usedBy = async (id: string) => {
      const [row] = await db().select().from(payrollRuns).where(eq(payrollRuns.id, id));
      const text = await getFieldCipher().decrypt(row!.totalsEnc!, {
        orgId: t.orgId,
        purpose: SEAL.totals,
      });
      return fromJson<{ pin: { versionIds: string[] } }>(text).pin.versionIds;
    };
    const versions = () =>
      db()
        .select()
        .from(ruleVersions)
        .where(and(eq(ruleVersions.orgId, t.orgId), eq(ruleVersions.status, 'approved')));
    /** A version with shipped values of its own to sign, among these or among all the others. */
    const withValues = async (test: (v: { versionKey: string; packKey: string }) => boolean) => {
      const signed = await db()
        .select()
        .from(ruleFieldProvenance)
        .where(
          and(eq(ruleFieldProvenance.orgId, t.orgId), ne(ruleFieldProvenance.field, STAND_IN)),
        );
      const version = (await versions()).find(
        (v) => test(v) && signed.some((p) => p.versionId === v.id),
      )!;
      return { version, field: signed.find((p) => p.versionId === version.id)!.field };
    };
    const reopen = async (test: (v: { versionKey: string; packKey: string }) => boolean) => {
      const { version, field } = await withValues(test);
      const reference = { versionId: version.id, field };
      await as(team.admin, (s) =>
        reopenField(s, { ...reference, reason: 'The notification reads differently.' }),
      );
      return reference;
    };
    /** Signed off again: a shipped value on a real site takes two people. */
    const signOff = async (value: { versionId: string; field: string }) => {
      for (const who of [team.admin, team.hr]) {
        const done = await as(who, (s) =>
          verifyField(s, { ...value, note: 'Checked against the notification.' }),
        );
        if (done.versionVerified) return;
      }
      throw new Error('The version is still unverified');
    };
    /** An off-cycle award for one person, computed, sent, verified and approved. */
    const approvedAward = async (label: string, payDate: string) => {
      const personId = team.fx.persons.asha;
      const run = await as(preparer, (s) =>
        createRun(s, {
          payGroupId: team.payGroupId,
          kind: 'off_cycle',
          label,
          payDate,
          personIds: [personId],
        }),
      );
      const award = await as(preparer, (s) =>
        requestAdjustment(s, {
          runId: run.id,
          personId,
          typeId: spotAward,
          amount: '250000',
          reason: 'Award for the handover.',
        }),
      );
      await decide(approver, 'payroll.adjustment', award.id);
      await compute(run.id);
      await as(preparer, (s) => sendForVerification(s, { runId: run.id }));
      await as(verifier, (s) => markReviewed(s, { runId: run.id, personIds: [personId] }));
      await as(verifier, (s) => verifyRun(s, { runId: run.id }));
      await as(approver, (s) => approveRun(s, { runId: run.id }));
      return run.id;
    };

    beforeAll(async () => {
      await verifyAll();
      await strict(true);
      runOne = await approvedAward('Handover award', '2026-09-29');
    });
    afterAll(async () => {
      await strict(false);
    });

    it('is not locked while a value it used is reopened, and says which gate stops it', async () => {
      const used = await usedBy(runOne);
      const value = await reopen((v) => used.includes(v.versionKey));
      expect((await rejection(as(preparer, (s) => lockRun(s, { runId: runOne }))))?.code).toBe(
        'errors.rules.unverifiedInUse',
      );
      // The second line of defence, without the gate: the run no longer replays as it was computed.
      const approved = await as(preparer, (s) => getRun(s, { runId: runOne }));
      expect(approved.status).toBe('approved');
      const [stored] = await db().select().from(payrollRuns).where(eq(payrollRuns.id, runOne));
      expect((await as(preparer, (s) => replayStoredRun(s, stored!))).identical).toBe(false);
      await signOff(value);
    });

    it('locks once it is signed off again, whatever the state of a rule it never used', async () => {
      const used = await usedBy(runOne);
      const usedPacks = new Set(
        (await versions()).filter((v) => used.includes(v.versionKey)).map((v) => v.packKey),
      );
      await reopen((v) => !usedPacks.has(v.packKey));
      const locked = await as(preparer, (s) => lockRun(s, { runId: runOne }));
      expect(locked.status).toBe('locked');
    });

    it('still locks on unverified values where verified rules are not required (the demo)', async () => {
      await strict(false);
      const used = await usedBy(runOne);
      await reopen((v) => used.includes(v.versionKey));
      const run = await approvedAward('Second award', '2026-09-30');
      expect((await as(preparer, (s) => lockRun(s, { runId: run }))).status).toBe('locked');
    });
  });

  describe('an entity closed on its last day', () => {
    it('takes no new pay group and no run for a period that begins after that day', async () => {
      const entityId = team.fx.entityId;
      // Closed on 30 September 2026: October's run begins after it, September's did not.
      await t.client.db
        .update(legalEntities)
        .set({ closedOn: '2026-09-27' })
        .where(eq(legalEntities.id, entityId));
      try {
        await expect(
          as(preparer, (s) =>
            createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-10' }),
          ),
        ).rejects.toMatchObject({ code: 'errors.payrollRun.entityClosedForPeriod' });
        await expect(
          as(team.hr, (s) =>
            createPayGroup(s, {
              legalEntityId: entityId,
              code: 'CLOSED-GRP',
              name: 'Group on a closed entity',
              settings: {
                effectiveFrom: '2026-10-01',
                payDate: { kind: 'last_day' },
                attendanceRule: 'period_ending_in_month',
              },
            }),
          ),
        ).rejects.toMatchObject({ code: 'errors.payrollRun.entityClosed' });
      } finally {
        await t.client.db
          .update(legalEntities)
          .set({ closedOn: null })
          .where(eq(legalEntities.id, entityId));
      }
    });
  });

  // A helper kept at the end so the story above reads in order.
  async function addOneOff(id: string): Promise<number> {
    return as(preparer, (s) =>
      addOneOffPeople(s, { runId: id, personIds: [team.fx.persons.bala] }),
    );
  }
  void excludePerson;
  void payrollRunPeople;
  void rowsOf;
});
