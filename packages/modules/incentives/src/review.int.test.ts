import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  employmentDetails,
  employments,
  incentiveCycleInputs,
  incentiveCycles,
  incentiveInputs,
  incentiveLines,
  people,
  positionVersions,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  approveRequest,
  sendBackRequest,
  withScope,
  type Actor,
} from '@solarhr/core';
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
import { setPayrollRunClockOverride } from '@solarhr/module-payroll-run';
import { createPayrollTeam, type PayrollTeam } from '@solarhr/module-payroll-run/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  approveCycle,
  cancelCycle,
  closeZeroCycle,
  computeCycleNow,
  createCycle,
  createScheme,
  enterInput,
  getCycle,
  getMyStatement,
  inputImportSpec,
  listInputs,
  proposeVersion,
  recordRunTaken,
  sendBackCycle,
  sendForVerification,
  setIncentivesClockOverride,
  verifyCycle,
  voidInput,
  type SchemeSpec,
} from './index';
import { seedIncentivesForTest } from './testing';

/*
 * The fixes of the independent review, each told as a case that fails on the code it fixed: a figure
 * entered twice for one sale, a team figure for one's own team, a year cap that a late input went round,
 * a cycle with nothing to pay, a version approved inside a cycle's period, a send-back by someone other
 * than the maker, a scheme that pays its own approver, a person a cycle pays nothing, the upload's rows of
 * one reference. Everything that goes through payroll is in `payout.int.test.ts` with real, locked runs.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));
const clock = at('2026-10-05');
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

describe.skipIf(!gate.available)('incentives: the review fixes (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let computer: Actor;
  let verifier: Actor;
  let hrExec: Actor;
  let hr2: Actor;
  let teamMember: Actor;
  let overlapApprover: Actor;
  const scheme = {} as Record<'units' | 'deal' | 'empty' | 'cap' | 'dealcap', string>;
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
      .orderBy(asc(incentiveLines.kind));
  const statusOf = async (cycleId: string) =>
    (await db().select().from(incentiveCycles).where(eq(incentiveCycles.id, cycleId)))[0]!.status;

  async function approvePendingRules(): Promise<void> {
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

  const define = async (
    code: string,
    kind: 'slab' | 'deal',
    spec: SchemeSpec,
    name = `Scheme ${code} (invented)`,
  ) => {
    const made = await as(team.hr, (s) =>
      createScheme(s, { code, name, kind, effectiveFrom: '2026-08-01', spec }),
    );
    return made.id;
  };

  const figure = (schemeId: string, key: 'lead' | 'bala' | 'dev', value: string, over = {}) => ({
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
  const deal = (ref: string, over = {}) => ({
    schemeId: scheme.deal,
    measure: 'value' as const,
    ref,
    periodFrom: '2026-08-01',
    periodTo: '2026-08-31',
    occurredOn: '2026-08-15',
    value: '1000000',
    shares: [{ personId: person('lead'), bps: 10_000 }],
    evidence: 'Signed order',
    ...over,
  });

  /** Opens, computes, sends, verifies and approves the next cycle of a scheme with three different people. */
  async function approvedCycle(schemeId: string): Promise<string> {
    const opened = await as(computer, (s) => createCycle(s, { schemeId }));
    await as(computer, (s) => computeCycleNow(s, opened.id));
    await as(computer, (s) => sendForVerification(s, { cycleId: opened.id }));
    await as(verifier, (s) => verifyCycle(s, { cycleId: opened.id }));
    await as(team.reviewer, (s) => approveCycle(s, { cycleId: opened.id }));
    return opened.id;
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedIncentivesForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'VINCEN', joinerStart: '2026-08-10' });
    const staff = (name: string, roleKey: string) =>
      createCompStaff(t, { name, roleKey }).then((x) => x.actor());
    computer = team.admin;
    verifier = await staff('Vikram Verifier Demo-Review', 'payroll');
    hrExec = await staff('Hema Executive Demo-Review', 'hr_executive');
    hr2 = await staff('Hari Second Demo-Review', 'hr_admin');
    teamMember = await staff('Tara Teammate Demo-Review', 'hr_executive');
    overlapApprover = await staff('Ola Overlap Demo-Review', 'hr_admin');
    // Two of the staff are also people of the team: one sits in Chetan's department, one is Asha.
    await db()
      .update(people)
      .set({ userId: teamMember.userId })
      .where(eq(people.id, person('chetan')));
    await db()
      .update(people)
      .set({ userId: overlapApprover.userId })
      .where(eq(people.id, person('asha')));
    scheme.units = await define('unitsrev', 'slab', SPEC);
    scheme.cap = await define('caprev', 'slab', { ...SPEC, capPerYear: '10000' });
    scheme.empty = await define('emptyrev', 'slab', SPEC);
    scheme.deal = await define('dealrev', 'deal', {
      ...SPEC,
      measureKey: 'deal',
      dealBasis: 'fixed',
      dealAmount: '10000',
      dealShare: '0',
    });
    scheme.dealcap = await define('dealcaprev', 'deal', {
      ...SPEC,
      measureKey: 'deal',
      dealBasis: 'fixed',
      dealAmount: '10000',
      dealShare: '0',
      capPerCycle: '10000',
    });
    await approvePendingRules();
  }, 600_000);

  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  describe('the same sale is paid once', () => {
    it('refuses a deal entered again for another period, in another case or for another person', async () => {
      await as(hrExec, (s) => enterInput(s, deal('DEAL-1')));
      for (const over of [
        { periodTo: '2026-08-30' },
        { periodFrom: '2026-09-01', periodTo: '2026-09-30', occurredOn: '2026-09-10' },
        { ref: 'deal-1' },
        { shares: [{ personId: person('bala'), bps: 10_000 }] },
      ])
        expect(
          (await rejection(as(hrExec, (s) => enterInput(s, deal('DEAL-1', over)))))?.code,
        ).toBe('errors.incentives.duplicateInput');
      // The database holds the line too: the key of a sale is its measure and reference alone.
      const [first] = await db()
        .select()
        .from(incentiveInputs)
        .where(eq(incentiveInputs.ref, 'DEAL-1'));
      expect(
        await refusedByDatabase(
          db()
            .insert(incentiveInputs)
            .values({
              orgId: t.orgId,
              schemeId: scheme.deal,
              measureKey: 'deal',
              ref: 'DEAL-1 again',
              periodFrom: '2026-09-01',
              periodTo: '2026-09-30',
              occurredOn: '2026-09-10',
              valueMilli: 1n,
              shares: [{ personId: person('bala'), bps: 10_000 }],
              evidence: 'x',
              dedupeKey: first!.dedupeKey,
              isEvent: true,
              subjectKey: '',
              enteredBy: hrExec.userId!,
              enteredOn: '2026-10-05',
            }),
        ),
      ).toMatch(/incentive_inputs_dedupe_uq|duplicate key/);
      // A voided one gives the reference back.
      await as(hrExec, (s) => voidInput(s, first!.id, 'Entered in error'));
      await as(hrExec, (s) => enterInput(s, deal('DEAL-1')));
    });

    it('refuses an overlapping period of one subject and reference, even when two are entered at once', async () => {
      await as(hrExec, (s) => enterInput(s, figure(scheme.units, 'bala', '4')));
      expect(
        (
          await rejection(
            as(hrExec, (s) =>
              enterInput(
                s,
                figure(scheme.units, 'bala', '1', {
                  periodFrom: '2026-08-20',
                  periodTo: '2026-09-10',
                  occurredOn: '2026-08-25',
                }),
              ),
            ),
          )
        )?.code,
      ).toBe('errors.incentives.duplicateInput');
      // The next period is a different figure.
      await as(hrExec, (s) =>
        enterInput(
          s,
          figure(scheme.units, 'bala', '1', {
            periodFrom: '2026-09-01',
            periodTo: '2026-09-30',
            occurredOn: '2026-09-10',
          }),
        ),
      );
      // Two entries for Dev at the same moment: one is kept, the other refused by the database's lock.
      const results = await Promise.allSettled([
        as(hrExec, (s) =>
          enterInput(s, figure(scheme.units, 'dev', '2', { periodTo: '2026-08-31' })),
        ),
        as(hrExec, (s) =>
          enterInput(
            s,
            figure(scheme.units, 'dev', '3', { periodFrom: '2026-08-15', periodTo: '2026-09-15' }),
          ),
        ),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const kept = await db()
        .select()
        .from(incentiveInputs)
        .where(
          and(
            eq(incentiveInputs.schemeId, scheme.units),
            eq(incentiveInputs.personId, person('dev')),
          ),
        );
      expect(kept).toHaveLength(1);
    });
  });

  describe('a figure for one’s own team', () => {
    it('is refused to someone of that team, whoever enters or voids it, in the service and the database', async () => {
      const [seat] = await db()
        .select({ department: positionVersions.departmentId })
        .from(employments)
        .innerJoin(positionVersions, eq(positionVersions.positionId, employments.positionId))
        .where(eq(employments.personId, person('chetan')))
        .limit(1);
      const team1 = {
        schemeId: scheme.units,
        measure: 'value' as const,
        departmentId: seat!.department,
        ref: 'team-1',
        periodFrom: '2026-08-01',
        periodTo: '2026-08-31',
        occurredOn: '2026-08-15',
        value: '5',
        shares: [],
        evidence: 'Team log',
      };
      expect((await rejection(as(teamMember, (s) => enterInput(s, team1))))?.code).toBe(
        'errors.incentives.ownTeam',
      );
      expect(
        await refusedByDatabase(
          db().insert(incentiveInputs).values({
            orgId: t.orgId,
            schemeId: scheme.units,
            measureKey: 'units',
            departmentId: seat!.department,
            ref: 'team-direct',
            periodFrom: '2026-08-01',
            periodTo: '2026-08-31',
            occurredOn: '2026-08-15',
            valueMilli: 1000n,
            evidence: 'x',
            dedupeKey: 'team-direct',
            subjectKey: seat!.department,
            enteredBy: teamMember.userId!,
            enteredOn: '2026-10-05',
          }),
        ),
      ).toMatch(/own team/);
      // Entered by someone outside the team, it cannot be voided by the team's member.
      const made = await as(hrExec, (s) => enterInput(s, team1));
      expect(
        (await rejection(as(teamMember, (s) => voidInput(s, made.id, 'Not right'))))?.code,
      ).toBe('errors.incentives.ownTeam');
      const row = await db().select().from(incentiveInputs).where(eq(incentiveInputs.id, made.id));
      expect(row[0]!.voidedAt).toBeNull();
      await as(hrExec, (s) => voidInput(s, made.id, 'Entered to test'));
    });

    it('is not for an employee to read or void by id', async () => {
      expect(await rejection(as(team.managers.lead, (s) => listInputs(s)))).toBeInstanceOf(
        AccessDeniedError,
      );
      expect(
        await rejection(as(team.managers.lead, (s) => voidInput(s, randomUUID(), 'Not mine'))),
      ).toBeInstanceOf(AccessDeniedError);
      // A statement is the person's own: a cycle that pays them nothing is not found.
      expect(
        await rejection(as(team.managers.director, (s) => getMyStatement(s, randomUUID()))),
      ).toBeInstanceOf(NotFoundError);
    });
  });

  describe('a cycle with nothing to pay, and a version approved inside its period', () => {
    it('is computed, cannot be sent, and a new version that cuts its dates must be followed by a new cycle', async () => {
      const opened = await as(computer, (s) => createCycle(s, { schemeId: scheme.empty }));
      await as(computer, (s) => computeCycleNow(s, opened.id));
      expect(
        (await rejection(as(computer, (s) => sendForVerification(s, { cycleId: opened.id }))))
          ?.code,
      ).toBe('errors.incentives.nothingToPay');
      expect((await as(computer, (s) => getCycle(s, opened.id))).zero).toBe(true);
      // A version approved from 16 August cuts the cycle of August.
      await as(team.hr, (s) =>
        proposeVersion(s, scheme.empty, {
          effectiveFrom: '2026-08-16',
          changeNote: 'Rates unchanged, new version',
          spec: { ...SPEC, slabs: [{ upTo: null, rate: '1100' }] },
        }),
      );
      await approvePendingRules();
      expect((await as(computer, (s) => getCycle(s, opened.id))).periodChanged).toBe(true);
      expect((await rejection(as(computer, (s) => computeCycleNow(s, opened.id))))?.code).toBe(
        'errors.incentives.periodChanged',
      );
      expect(
        (
          await rejection(
            as(team.reviewer, (s) =>
              closeZeroCycle(s, { cycleId: opened.id, reason: 'Nothing sold' }),
            ),
          )
        )?.code,
      ).toBe('errors.incentives.periodChanged');
      await as(computer, (s) =>
        cancelCycle(s, { cycleId: opened.id, reason: 'A new version cut it' }),
      );
      expect(await statusOf(opened.id)).toBe('cancelled');
      // The scheme opens the cycle again, now cut on the 15th.
      const again = await as(computer, (s) => createCycle(s, { schemeId: scheme.empty }));
      expect(again.serial).toBe('INC-EMPTYREV-260801');
      const cut = await as(computer, (s) => getCycle(s, again.id));
      expect([cut.periodFrom, cut.periodTo, cut.days]).toEqual(['2026-08-01', '2026-08-15', 15]);
      await as(computer, (s) => computeCycleNow(s, again.id));
      // Closed by a second person, with a reason, never by the one who computed it.
      expect(
        (
          await rejection(
            as(computer, (s) => closeZeroCycle(s, { cycleId: again.id, reason: 'Nothing sold' })),
          )
        )?.code,
      ).toBe('errors.incentives.stage.approverActedBefore');
      expect(
        (
          await rejection(
            as(team.reviewer, (s) => closeZeroCycle(s, { cycleId: again.id, reason: '' })),
          )
        )?.code,
      ).toBe('errors.incentives.commentRequired');
      await as(team.reviewer, (s) =>
        closeZeroCycle(s, { cycleId: again.id, reason: 'Nothing sold in the first half' }),
      );
      const [closed] = await db()
        .select()
        .from(incentiveCycles)
        .where(eq(incentiveCycles.id, again.id));
      expect(closed).toMatchObject({
        status: 'closed',
        approvedBy: team.reviewer.userId,
        closedReason: 'Nothing sold in the first half',
      });
      // A closed cycle never changes, and the next period opens.
      expect(
        await refusedByDatabase(
          db()
            .update(incentiveCycles)
            .set({ status: 'draft' })
            .where(eq(incentiveCycles.id, again.id)),
        ),
      ).toMatch(/closed cycle/);
      const next = await as(computer, (s) => createCycle(s, { schemeId: scheme.empty }));
      const second = await as(computer, (s) => getCycle(s, next.id));
      expect([second.periodFrom, second.periodTo]).toEqual(['2026-08-16', '2026-08-31']);
    });

    it('cannot be closed when it has something to pay', async () => {
      await as(hrExec, (s) =>
        enterInput(
          s,
          figure(scheme.empty, 'lead', '1', { periodFrom: '2026-08-16', occurredOn: '2026-08-20' }),
        ),
      );
      const open = (
        await db().select().from(incentiveCycles).where(eq(incentiveCycles.schemeId, scheme.empty))
      ).find((c) => c.periodFrom === '2026-08-16')!;
      await as(computer, (s) => computeCycleNow(s, open.id));
      expect(
        (
          await rejection(
            as(team.reviewer, (s) =>
              closeZeroCycle(s, { cycleId: open.id, reason: 'Nothing sold' }),
            ),
          )
        )?.code,
      ).toBe('errors.incentives.notZero');
    });
  });

  describe('the year cap, with a late input', () => {
    let august = '';
    let september = '';
    it('is applied once over what is paid this year, this cycle’s earning and its adjustments together', async () => {
      // Cap ₹10,000 a year. August: Lead earns 8 units = ₹8,000, approved and taken by a run.
      await as(hrExec, (s) => enterInput(s, figure(scheme.cap, 'lead', '8')));
      august = await approvedCycle(scheme.cap);
      const taken = new Map(
        (await linesOf(august))
          .filter((l) => l.amountPaise > 0n)
          .map((l) => [l.id, { amount: l.amountPaise, carried: false, held: false }] as const),
      );
      await as(computer, (s) =>
        recordRunTaken(s, { runId: randomUUID(), payDate: '2026-08-31', taken, released: [] }),
      );
      expect(await statusOf(august)).toBe('paid');
      // September: Lead earns 2 units = ₹2,000 and a late August input adds 2 more: that would be ₹12,000.
      await as(hrExec, (s) =>
        enterInput(
          s,
          figure(scheme.cap, 'lead', '2', {
            periodFrom: '2026-09-01',
            periodTo: '2026-09-30',
            occurredOn: '2026-09-10',
          }),
        ),
      );
      const late = await as(hrExec, (s) =>
        enterInput(s, figure(scheme.cap, 'lead', '2', { ref: 'late', occurredOn: '2026-08-20' })),
      );
      const opened = await as(computer, (s) => createCycle(s, { schemeId: scheme.cap }));
      september = opened.id;
      await as(computer, (s) => computeCycleNow(s, september));
      const mine = (await linesOf(september)).filter((l) => l.personId === person('lead'));
      expect(mine.reduce((n, l) => n + l.amountPaise, 0n)).toBe(200_000n);
      expect(mine.some((l) => l.kind === 'adjustment')).toBe(false);
      // The late input added nothing, so it is not used up: it is still open for a later cycle.
      const used = await db()
        .select()
        .from(incentiveCycleInputs)
        .where(eq(incentiveCycleInputs.inputId, late.id));
      expect(used).toHaveLength(0);
      const words = JSON.stringify(mine[0]!.steps);
      expect(words).not.toContain('cap.year');
    });

    it('says which year it is, from the pack', async () => {
      const view = await as(computer, (s) => getCycle(s, september));
      const caps = view.rule.find((r) => r.code === 'rule.caps');
      expect(caps?.params).toMatchObject({ yearPaise: '1000000', year: 'fy' });
    });

    it('does not pay a person the cycle pays, and is not verified by them (the database too)', async () => {
      // Direct: the database refuses the verifier who is paid by the cycle.
      const leadUser = team.managers.lead.userId!;
      expect(
        await refusedByDatabase(
          db()
            .update(incentiveCycles)
            .set({ status: 'verified', verifiedBy: leadUser })
            .where(eq(incentiveCycles.id, september)),
        ),
      ).toMatch(/pays them/);
      expect(await statusOf(september)).toBe('computed');
    });

    it('goes on after an approver sends the request back in the inbox, whoever computes it again', async () => {
      await as(computer, (s) => sendForVerification(s, { cycleId: september }));
      const [request] = await db()
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.entityId, september),
            eq(approvalRequests.entityType, 'incentives.cycle_verification'),
            eq(approvalRequests.status, 'pending'),
          ),
        );
      await as(verifier, (s) => sendBackRequest(s, request!.id, { comment: 'Check Lead’s units' }));
      expect(await statusOf(september)).toBe('draft');
      // Another HR administrator computes it again and sends it: nobody is stuck behind the first maker.
      await as(hr2, (s) => computeCycleNow(s, september));
      await as(hr2, (s) => sendForVerification(s, { cycleId: september }));
      await as(verifier, (s) => verifyCycle(s, { cycleId: september }));
      await as(team.reviewer, (s) => approveCycle(s, { cycleId: september }));
      expect(await statusOf(september)).toBe('approved');
    });

    it('can be sent back after approval while nothing is taken, and not once it is', async () => {
      await as(computer, (s) =>
        sendBackCycle(s, { cycleId: september, comment: 'One more check' }),
      );
      const [back] = await db()
        .select()
        .from(incentiveCycles)
        .where(eq(incentiveCycles.id, september));
      expect(back).toMatchObject({ status: 'draft', sentBackReason: 'One more check' });
      // Computed again, the lines are made again (nothing was taken).
      await as(hr2, (s) => computeCycleNow(s, september));
      expect((await linesOf(september)).length).toBeGreaterThan(0);
      // The paid August cycle cannot be sent back, and the database refuses to touch its paid lines.
      expect(
        (
          await rejection(
            as(computer, (s) => sendBackCycle(s, { cycleId: august, comment: 'Too late' })),
          )
        )?.code,
      ).toBe('errors.incentives.cannotSendBack');
      const paidLine = (await linesOf(august)).find((l) => l.paidRunId !== null)!;
      expect(
        await refusedByDatabase(
          db().delete(incentiveLines).where(eq(incentiveLines.id, paidLine.id)),
        ),
      ).toMatch(/cannot be added or removed|never removed/);
    });
  });

  describe('a paid input and the cap of its cycle', () => {
    it('is never voided once a paid cycle used it, so it cannot be entered again and paid twice', async () => {
      const [used] = await db()
        .select()
        .from(incentiveInputs)
        .where(
          and(
            eq(incentiveInputs.schemeId, scheme.cap),
            eq(incentiveInputs.personId, person('lead')),
            eq(incentiveInputs.ref, ''),
            eq(incentiveInputs.periodFrom, '2026-08-01'),
          ),
        );
      expect(
        (await rejection(as(hrExec, (s) => voidInput(s, used!.id, 'Entered in error'))))?.code,
      ).toBe('errors.incentives.inputPaid');
      // The database says the same to anything that does not go through the service.
      expect(
        await refusedByDatabase(
          db()
            .update(incentiveInputs)
            .set({ voidedAt: new Date(), voidedBy: hrExec.userId, voidReason: 'Direct' })
            .where(eq(incentiveInputs.id, used!.id)),
        ),
      ).toMatch(/never voided/);
    });

    it('a late deal does not take a person past the cap of the cycle it belongs to', async () => {
      // Cap ₹10,000 a cycle; a deal pays ₹10,000. August: Lead has one deal, so the cycle's cap is reached.
      const share = [{ personId: person('lead'), bps: 10_000 }];
      const dealOf = (ref: string, over = {}) => ({
        schemeId: scheme.dealcap,
        measure: 'value' as const,
        ref,
        periodFrom: '2026-08-01',
        periodTo: '2026-08-31',
        occurredOn: '2026-08-15',
        value: '1000000',
        shares: share,
        evidence: 'Signed order',
        ...over,
      });
      await as(hrExec, (s) => enterInput(s, dealOf('CAP-A')));
      const august = await approvedCycle(scheme.dealcap);
      const taken = new Map(
        (await linesOf(august))
          .filter((l) => l.amountPaise > 0n)
          .map((l) => [l.id, { amount: l.amountPaise, carried: false, held: false }] as const),
      );
      expect([...taken.values()].map((x) => x.amount)).toEqual([1_000_000n]);
      await as(computer, (s) =>
        recordRunTaken(s, { runId: randomUUID(), payDate: '2026-08-31', taken, released: [] }),
      );
      // A second August deal arrives after the cycle was paid.
      const late = await as(hrExec, (s) =>
        enterInput(s, dealOf('CAP-B', { occurredOn: '2026-08-20' })),
      );
      const sept = await as(computer, (s) => createCycle(s, { schemeId: scheme.dealcap }));
      await as(computer, (s) => computeCycleNow(s, sept.id));
      const mine = (await linesOf(sept.id)).filter((l) => l.personId === person('lead'));
      expect(mine.reduce((n, l) => n + l.amountPaise, 0n)).toBe(0n);
      expect(mine.some((l) => l.kind === 'adjustment')).toBe(false);
      // It paid nothing, so it is not used up.
      expect(
        await db()
          .select()
          .from(incentiveCycleInputs)
          .where(eq(incentiveCycleInputs.inputId, late.id)),
      ).toHaveLength(0);
    });
  });

  describe('a scheme that pays its approver', () => {
    it('is not approved by someone the scheme is for', async () => {
      await as(team.hr, (s) =>
        proposeVersion(s, scheme.units, {
          effectiveFrom: '2026-11-01',
          changeNote: 'A new rate',
          spec: { ...SPEC, slabs: [{ upTo: null, rate: '1200' }] },
        }),
      );
      const [request] = await db()
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.entityType, 'rules.version'),
            eq(approvalRequests.status, 'pending'),
          ),
        );
      // Ola sits in a seat the scheme is for (the person Asha): the approval is refused and rolled back.
      expect(
        (
          await rejection(
            as(overlapApprover, (s) =>
              approveRequest(s, request!.id, { comment: null }, { now: clock }),
            ),
          )
        )?.code,
      ).toBe('errors.incentives.stage.ownScheme');
      await approvePendingRules();
    });
  });

  describe('the upload', () => {
    it('says so when the rows of one reference disagree, instead of ignoring them', async () => {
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
      const row = (
        code: string,
        share: number,
        value: string,
        evidence: string,
        from = '2026-08-01',
      ) => [
        'dealrev',
        'value',
        code,
        undefined,
        'DEAL-2',
        from,
        '2026-08-31',
        '2026-08-15',
        value,
        share,
        undefined,
        evidence,
      ];
      sheet.addRow(row(codeOf('lead'), 10000, '2000000', 'Signed order'));
      sheet.addRow(row(codeOf('bala'), 4000, '2500000', 'Signed order')); // another value
      sheet.addRow(row(codeOf('bala'), 4000, '2000000', 'Another paper')); // another evidence
      sheet.addRow(row(codeOf('bala'), 4000, '2000000', 'Signed order', '2026-08-02')); // another period
      const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
      const report = await as(hrExec, (s) =>
        dryRunImport(s, inputImportSpec, { fileName: 'deal.xlsx', bytes }),
      );
      expect(report.ok).toBe(false);
      const where = report.errors.map((e) => `${e.row}:${e.column ?? ''}`);
      expect(where).toEqual(
        expect.arrayContaining([
          `${first + 1}:value`,
          `${first + 2}:evidence`,
          `${first + 3}:periodFrom`,
        ]),
      );
      expect(report.errors.some((e) => e.row === first)).toBe(false);
    });
  });
});
