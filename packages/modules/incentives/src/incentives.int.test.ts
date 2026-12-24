import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  employmentDetails,
  employments,
  incentiveCycles,
  incentiveInputs,
  incentiveLines,
  incentiveStatements,
  people,
} from '@solarhr/db';
import { AccessDeniedError, approveRequest, withScope, type Actor } from '@solarhr/core';
import { createTemplate, dryRunImport } from '@solarhr/core/excel';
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
  computeCycleNow,
  createCycle,
  createScheme,
  enterInput,
  getCycle,
  getMyStatement,
  incentiveClawbacksDue,
  incentivesDue,
  inputImportSpec,
  listSchemes,
  myStatements,
  proposeVersion,
  sendBackCycle,
  sendForVerification,
  setIncentivesClockOverride,
  verifyCycle,
  type SchemeSpec,
} from './index';
import { cycleAfter, cycleContaining } from './pure';
import { cycleRules, schemeRow } from './schemes';
import { seedIncentivesForTest } from './testing';

/*
 * Incentives told as one story with a team of invented people under a prefix of its own: a slab scheme
 * (₹1,000 a unit) defined by HR and approved by someone else; inputs entered by an executive; the August
 * cycle computed by one person, verified by a second, approved by a third; paid as an earning of the real
 * August payroll run to the paisa; the statement of each person; a late input that arrives as an
 * adjustment line in September; and a new version that changes the cycle from monthly to bi-weekly.
 * Every date is fixed and the clocks are pinned, so the tests pass at any hour and on any day.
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

describe.skipIf(!gate.available)('incentives (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let computer: Actor;
  let verifier: Actor;
  let preparer: Actor;
  let hrExec: Actor;
  let payee: Actor;
  let payeeUserId: string;
  let schemeId: string;
  let augCycle: string;
  let augRun: string;
  let sepCycle: string;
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
  const refusedByDatabase = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };
  const linesOf = (cycleId: string) =>
    db()
      .select()
      .from(incentiveLines)
      .where(eq(incentiveLines.cycleId, cycleId))
      .orderBy(asc(incentiveLines.personId), asc(incentiveLines.kind));
  const amountFor = async (cycleId: string, key: 'lead' | 'bala', kind = 'earning') =>
    (await linesOf(cycleId)).find((l) => l.personId === person(key) && l.kind === kind)
      ?.amountPaise;

  /** Approves the rule version waiting in the approval engine, as the reviewer (not the maker). */
  async function approvePendingRule(): Promise<void> {
    const pending = await db()
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, 'rules.version'),
          eq(approvalRequests.status, 'pending'),
        ),
      );
    expect(pending.length).toBeGreaterThan(0);
    for (const request of pending)
      await as(team.reviewer, (s) =>
        approveRequest(s, request.id, { comment: null }, { now: clock }),
      );
  }

  const unitsInput = (personKey: 'lead' | 'bala', value: string, over = {}) => ({
    schemeId,
    measure: 'value' as const,
    personId: person(personKey),
    ref: '',
    periodFrom: '2026-08-01',
    periodTo: '2026-08-31',
    occurredOn: '2026-08-15',
    value,
    shares: [],
    evidence: 'Site log, August',
    ...over,
  });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedIncentivesForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'VINCEN', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'VINCEN', noBank: [] });
    const staff = (name: string, roleKey: string) =>
      createCompStaff(t, { name, roleKey }).then((x) => x.actor());
    computer = team.admin;
    verifier = await staff('Vikram Verifier Demo-Incentive', 'payroll');
    preparer = await staff('Prema Preparer Demo-Incentive', 'payroll');
    hrExec = await staff('Hema Executive Demo-Incentive', 'hr_executive');
    // A second payroll person, who will turn out to be a person the cycle pays.
    payee = await staff('Pia Payee Demo-Incentive', 'payroll');
    payeeUserId = payee.userId!;
  }, 600_000);

  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  describe('the scheme', () => {
    it('is defined by HR and in force only after someone else approves it', async () => {
      const made = await as(team.hr, (s) =>
        createScheme(s, {
          code: 'unitsbonus',
          name: 'Units bonus (invented)',
          kind: 'slab',
          effectiveFrom: '2026-08-01',
          spec: SPEC,
        }),
      );
      schemeId = made.id;
      const before = await as(team.hr, (s) => listSchemes(s));
      expect(before.find((x) => x.id === schemeId)).toMatchObject({
        inForceFrom: null,
        pending: true,
      });
      // A cycle cannot be opened before a version is approved.
      expect((await rejection(as(computer, (s) => createCycle(s, { schemeId }))))?.code).toBe(
        'errors.incentives.noVersion',
      );
      await approvePendingRule();
      const after = await as(team.hr, (s) => listSchemes(s));
      expect(after.find((x) => x.id === schemeId)).toMatchObject({
        inForceFrom: '2026-08-01',
        pending: false,
      });
    });
  });

  describe('inputs', () => {
    it('are entered once, never by a person for themselves, and never edited', async () => {
      await as(hrExec, (s) => enterInput(s, unitsInput('lead', '10')));
      await as(hrExec, (s) => enterInput(s, unitsInput('bala', '4.5')));
      expect(
        (await rejection(as(hrExec, (s) => enterInput(s, unitsInput('lead', '10')))))?.code,
      ).toBe('errors.incentives.duplicateInput');
      expect(
        (await rejection(as(hrExec, (s) => enterInput(s, unitsInput('lead', '1.0005')))))?.code,
      ).toBe('errors.incentives.badValue');
      // The database refuses an input entered by the person it pays, and an edited one.
      const own = refusedByDatabase(
        db()
          .insert(incentiveInputs)
          .values({
            orgId: t.orgId,
            schemeId,
            measureKey: 'units',
            personId: person('lead'),
            periodFrom: '2026-08-01',
            periodTo: '2026-08-31',
            occurredOn: '2026-08-16',
            valueMilli: 1000n,
            evidence: 'x',
            dedupeKey: 'own',
            enteredBy: team.managers.lead.userId!,
            enteredOn: '2026-09-28',
          }),
      );
      expect(await own).toMatch(/pays themselves/);
      const [row] = await db()
        .select()
        .from(incentiveInputs)
        .where(eq(incentiveInputs.schemeId, schemeId));
      expect(
        await refusedByDatabase(
          db()
            .update(incentiveInputs)
            .set({ valueMilli: 1n })
            .where(eq(incentiveInputs.id, row!.id)),
        ),
      ).toMatch(/never edited/);
    });
    it('are checked by the upload’s dry run, row by row, and a dry run writes nothing', async () => {
      const codes = await db()
        .select({ personId: employments.personId, code: employmentDetails.employeeCode })
        .from(employmentDetails)
        .innerJoin(employments, eq(employments.id, employmentDetails.employmentId))
        .where(eq(employmentDetails.orgId, t.orgId));
      const codeOf = (key: 'lead' | 'bala') => codes.find((c) => c.personId === person(key))!.code!;
      const template = await as(hrExec, (s) => createTemplate(s, inputImportSpec));
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Buffer.from(template) as never);
      const sheet = workbook.getWorksheet('Data')!;
      const first = sheet.rowCount + 1;
      const row = (scheme: string, code: string, on: string, value: string, evidence: string) => [
        scheme,
        'value',
        code,
        undefined,
        undefined,
        on.slice(0, 8) + '01',
        on.slice(0, 8) + '30',
        on,
        value,
        undefined,
        undefined,
        evidence,
      ];
      sheet.addRow(row('unitsbonus', codeOf('bala'), '2026-09-12', '3', 'Site log, September')); // fine
      sheet.addRow(row('unitsbonus', codeOf('lead'), '2026-08-15', '10', 'Site log, August')); // entered already
      sheet.addRow(row('nosuchscheme', codeOf('bala'), '2026-09-12', '3', 'Site log')); // no scheme
      sheet.addRow(row('unitsbonus', 'NOPE-0000', '2026-09-12', '3', 'Site log')); // no person
      sheet.addRow(row('unitsbonus', codeOf('bala'), '2026-09-13', '3', '')); // no evidence
      const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
      const before = await db()
        .select()
        .from(incentiveInputs)
        .where(eq(incentiveInputs.schemeId, schemeId));
      const report = await as(hrExec, (s) =>
        dryRunImport(s, inputImportSpec, { fileName: 'inputs.xlsx', bytes }),
      );
      expect(report.ok).toBe(false);
      const where = report.errors.map((e) => `${e.row}:${e.column ?? ''}`);
      expect(where).toEqual(
        expect.arrayContaining([
          `${first + 1}:`, // entered already
          `${first + 2}:scheme`,
          `${first + 3}:employeeCode`,
          `${first + 4}:evidence`,
        ]),
      );
      expect(report.errors.some((e) => e.row === first)).toBe(false);
      expect(report.errors.find((e) => e.row === first + 1)?.message).toBe(
        'This input was already entered.',
      );
      expect(report.errors.every((e) => e.message.length > 0)).toBe(true);
      expect(report.annotated).not.toBeNull();
      const after = await db()
        .select()
        .from(incentiveInputs)
        .where(eq(incentiveInputs.schemeId, schemeId));
      expect(after).toHaveLength(before.length);
    });
  });

  describe('the August cycle', () => {
    it('is computed to the paisa and the same again', async () => {
      const opened = await as(computer, (s) => createCycle(s, { schemeId }));
      augCycle = opened.id;
      expect(opened.serial).toMatch(/^INC-UNITSBONUS-260801$/);
      await as(computer, (s) => computeCycleNow(s, augCycle));
      // 10 units and 4.5 units at ₹1,000 each.
      expect(await amountFor(augCycle, 'lead')).toBe(1_000_000n);
      expect(await amountFor(augCycle, 'bala')).toBe(450_000n);
      const first = (await linesOf(augCycle)).map((l) => [l.personId, l.kind, l.amountPaise]);
      await as(computer, (s) => computeCycleNow(s, augCycle));
      expect((await linesOf(augCycle)).map((l) => [l.personId, l.kind, l.amountPaise])).toEqual(
        first,
      );
      const [row] = await db()
        .select()
        .from(incentiveCycles)
        .where(eq(incentiveCycles.id, augCycle));
      expect(row!.versionIds).toHaveLength(1);
      expect(row!.terms).toBeTruthy();
    });

    it('is stale when an input changes, and cannot be verified until computed again', async () => {
      await as(hrExec, (s) => enterInput(s, unitsInput('bala', '0.5', { ref: 'extra' })));
      expect((await as(computer, (s) => getCycle(s, augCycle))).stale).toBe(true);
      expect(
        (await rejection(as(computer, (s) => sendForVerification(s, { cycleId: augCycle }))))?.code,
      ).toBe('errors.incentives.stale');
      await as(computer, (s) => computeCycleNow(s, augCycle));
      expect((await as(computer, (s) => getCycle(s, augCycle))).stale).toBe(false);
      expect(await amountFor(augCycle, 'bala')).toBe(500_000n);
    });

    it('needs three different people: the computer, a verifier and an approver', async () => {
      await as(computer, (s) => sendForVerification(s, { cycleId: augCycle }));
      // The person who computed it cannot verify it, although they hold the right.
      expect(
        (await rejection(as(computer, (s) => verifyCycle(s, { cycleId: augCycle }))))?.code,
      ).toBe('errors.incentives.stage.verifierIsPreparer');
      // Sent back with a reason it returns to draft; computed and sent again.
      await as(verifier, (s) =>
        sendBackCycle(s, { cycleId: augCycle, comment: 'Check the units of Bala.' }),
      );
      const [back] = await db()
        .select()
        .from(incentiveCycles)
        .where(eq(incentiveCycles.id, augCycle));
      expect(back).toMatchObject({ status: 'draft', sentBackReason: 'Check the units of Bala.' });
      await as(computer, (s) => computeCycleNow(s, augCycle));
      await as(computer, (s) => sendForVerification(s, { cycleId: augCycle }));
      await as(verifier, (s) => verifyCycle(s, { cycleId: augCycle }));
      // The computer cannot approve either, nor can the verifier's step be skipped.
      expect(
        (await rejection(as(computer, (s) => approveCycle(s, { cycleId: augCycle }))))?.code,
      ).toBe('errors.incentives.stage.approverActedBefore');
      expect(
        await rejection(as(hrExec, (s) => approveCycle(s, { cycleId: augCycle }))),
      ).toBeInstanceOf(AccessDeniedError);
      await as(team.reviewer, (s) => approveCycle(s, { cycleId: augCycle }));
      const [row] = await db()
        .select()
        .from(incentiveCycles)
        .where(eq(incentiveCycles.id, augCycle));
      expect(row).toMatchObject({
        status: 'approved',
        preparedBy: computer.userId,
        verifiedBy: verifier.userId,
        approvedBy: team.reviewer.userId,
      });
      // The database refuses the computer as the approver on its own.
      expect(
        await refusedByDatabase(
          db()
            .update(incentiveCycles)
            .set({ approvedBy: computer.userId })
            .where(eq(incentiveCycles.id, augCycle)),
        ),
      ).toMatch(/neither the person who computed/);
    });

    it('is earned and unpaid until payroll takes it', async () => {
      const due = await as(team.hr, (s) => incentivesDue(s, person('lead'), '2026-09-28'));
      expect(due.amountPaise).toBe('1000000');
      const none = await as(team.hr, (s) => incentiveClawbacksDue(s, person('lead'), '2026-09-28'));
      expect(none.dueNowPaise).toBe('0');
    });
  });

  describe('payroll', () => {
    it('pays the cycle as an earning of the August run, to the paisa, and marks it paid', async () => {
      await closeAttendancePeriod(t, team, {
        from: '2026-07-26',
        to: '2026-08-25',
        holidays: ['2026-08-15'],
        now: clock,
      });
      const run = await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
      );
      augRun = run.id;
      await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: clock }));
      expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
      await as(preparer, (s) => sendRunForVerification(s, { runId: run.id }));
      const variance = await as(verifier, (s) => getVariance(s, { runId: run.id }));
      const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
      if (flagged.length > 0)
        await as(verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
      await as(verifier, (s) => verifyRunStage(s, { runId: run.id }));
      await as(team.reviewer, (s) => approveRun(s, { runId: run.id }));
      await as(preparer, (s) => lockRun(s, { runId: run.id }));

      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId: run.id, personId: person('lead') }),
      );
      const line = sheet.sections
        .flatMap((x) => x.lines)
        .find((l) => l.code.includes('src.incentives.'));
      expect(line).toBeTruthy();
      const locked = await as(preparer, (s) => runPeopleLocked(s, { runId: run.id }));
      const lead = locked.find((p) => p.personId === person('lead'))!;
      expect(
        lead.lines.filter((l) => l.code.includes('src.incentives.')).map((l) => l.amount),
      ).toEqual(['1000000']);
      const bala = locked.find((p) => p.personId === person('bala'))!;
      expect(
        bala.lines.filter((l) => l.code.includes('src.incentives.')).map((l) => l.amount),
      ).toEqual(['500000']);

      const [cycle] = await db()
        .select()
        .from(incentiveCycles)
        .where(eq(incentiveCycles.id, augCycle));
      expect(cycle).toMatchObject({ status: 'paid', paidOn: '2026-08-31' });
      const paid = await linesOf(augCycle);
      expect(paid.filter((l) => l.amountPaise > 0n).every((l) => l.paidRunId === run.id)).toBe(
        true,
      );
      // Nothing is due any more, and a paid cycle cannot be edited, even by the owner.
      expect(
        (await as(team.hr, (s) => incentivesDue(s, person('lead'), '2026-09-28'))).amountPaise,
      ).toBe('0');
      expect(
        await refusedByDatabase(
          db()
            .update(incentiveCycles)
            .set({ status: 'draft' })
            .where(eq(incentiveCycles.id, augCycle)),
        ),
      ).toMatch(/closed cycle/);
      expect(
        await refusedByDatabase(
          db()
            .update(incentiveLines)
            .set({ amountPaise: 1n })
            .where(eq(incentiveLines.cycleId, augCycle)),
        ),
      ).toMatch(/cannot be changed/);
    });

    it('gives each person a statement of their own', async () => {
      const queued = await db()
        .select()
        .from(incentiveStatements)
        .where(eq(incentiveStatements.cycleId, augCycle));
      expect(queued.map((q) => q.personId).sort()).toEqual([person('bala'), person('lead')].sort());
      const list = await as(team.managers.lead, (s) => myStatements(s));
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ netPaise: '1000000', status: 'paid' });
      const statement = await as(team.managers.lead, (s) => getMyStatement(s, augCycle));
      expect(statement.netPaise).toBe('1000000');
      expect(statement.inputs.map((i) => i.valueMilli)).toEqual(['10000']);
      expect(statement.lines[0]!.steps.some((x) => x.code === 'slab.all')).toBe(true);
    });
  });

  describe('September', () => {
    it('brings a late input for the paid cycle as an adjustment line', async () => {
      clock = at('2026-10-05');
      await as(hrExec, (s) =>
        enterInput(s, unitsInput('lead', '2.5', { ref: 'late', occurredOn: '2026-08-20' })),
      );
      // Bala has September units of their own, so the cycle pays Bala too.
      await as(hrExec, (s) =>
        enterInput(
          s,
          unitsInput('bala', '3', {
            ref: 'sept',
            periodFrom: '2026-09-01',
            periodTo: '2026-09-30',
            occurredOn: '2026-09-12',
          }),
        ),
      );
      const opened = await as(computer, (s) => createCycle(s, { schemeId }));
      expect(opened.serial).toBe('INC-UNITSBONUS-260901');
      sepCycle = opened.id;
      await as(computer, (s) => computeCycleNow(s, opened.id));
      // 2.5 more units at ₹1,000, for the August cycle, in this one.
      expect(await amountFor(opened.id, 'lead', 'adjustment')).toBe(250_000n);
      const adjustment = (await linesOf(opened.id)).find((l) => l.kind === 'adjustment')!;
      expect(adjustment.adjustsCycleId).toBe(augCycle);
      // The paid August cycle is untouched.
      expect(await amountFor(augCycle, 'lead')).toBe(1_000_000n);
      expect(augRun).toBeTruthy();
    });
  });

  describe('a person the cycle pays', () => {
    it('cannot take a stage of it, although they hold the right', async () => {
      await as(computer, (s) => sendForVerification(s, { cycleId: sepCycle }));
      // The second payroll person is now Bala, whom the cycle pays: they may not verify it.
      await db()
        .update(people)
        .set({ userId: payeeUserId })
        .where(eq(people.id, person('bala')));
      const refused = await rejection(as(payee, (s) => verifyCycle(s, { cycleId: sepCycle })));
      expect(refused).toBeInstanceOf(AccessDeniedError);
      expect(refused?.code).toBe('errors.incentives.stage.ownPayout');
      const [row] = await db()
        .select()
        .from(incentiveCycles)
        .where(eq(incentiveCycles.id, sepCycle));
      expect(row).toMatchObject({ status: 'computed', verifiedBy: null });
    });

    it('is not refused for a line of nothing: a person the cycle pays nothing may verify it', async () => {
      // Now they are Dev, whose line in this cycle is zero (the scheme is company-wide).
      await db()
        .update(people)
        .set({ userId: null })
        .where(eq(people.id, person('bala')));
      await db()
        .update(people)
        .set({ userId: payeeUserId })
        .where(eq(people.id, person('dev')));
      await as(payee, (s) => verifyCycle(s, { cycleId: sepCycle }));
      const [row] = await db()
        .select()
        .from(incentiveCycles)
        .where(eq(incentiveCycles.id, sepCycle));
      expect(row).toMatchObject({ status: 'verified', verifiedBy: payeeUserId });
    });
  });

  describe('the cycle length is a rule', () => {
    it('changes from monthly to bi-weekly by a new version alone, and the cycle straddling the date is cut', async () => {
      await as(team.hr, (s) =>
        proposeVersion(s, schemeId, {
          effectiveFrom: '2026-11-16',
          changeNote: 'Fortnightly from mid November',
          spec: { ...SPEC, cycle: 'biweekly', cycleAnchor: '2026-11-16' },
        }),
      );
      await approvePendingRule();
      const rules = await as(team.hr, async (s) => cycleRules(s, await schemeRow(s, schemeId)));
      expect(rules.map((r) => [r.effectiveFrom, r.effectiveTo, r.unit])).toEqual([
        ['2026-08-01', '2026-11-15', 'monthly'],
        ['2026-11-16', null, 'biweekly'],
      ]);
      // October is a whole month; the monthly cycle of November ends the day before the new version.
      expect(cycleContaining('2026-10-20', rules)).toEqual({
        from: '2026-10-01',
        to: '2026-10-31',
        days: 31,
        naturalDays: 31,
      });
      const november = cycleContaining('2026-11-01', rules)!;
      expect(november).toEqual({ from: '2026-11-01', to: '2026-11-15', days: 15, naturalDays: 30 });
      expect(cycleAfter(november, rules)).toEqual({
        from: '2026-11-16',
        to: '2026-11-29',
        days: 14,
        naturalDays: 14,
      });
    });
  });
});
