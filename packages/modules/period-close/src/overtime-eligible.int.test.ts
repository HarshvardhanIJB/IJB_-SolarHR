import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDailyRecords,
  attendanceDutyRequests,
  attendanceHolidayClaims,
  companyChangeRequests,
  periodCloseOvertime,
  periodClosePeriods,
  personOvertimeClasses,
  ruleRevisions,
  ruleVersions,
} from '@solarhr/db';
import {
  approveRequest,
  DEFAULT_OVERTIME_RULES,
  reassignApproval,
  rejectRequest,
  overtimeRulesOn,
  withScope,
  type Actor,
  type OvertimeRules,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  answerDutyProposal,
  countingDutyRequests,
  dutyRequestFacts,
  giveRestDay,
  restDaysOwedTo,
  proposeDuty,
  recomputeForPeople,
  registerHolidayProvider,
  registerLeaveProvider,
  requestDuty,
  restDays,
  setClockOverride,
} from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import {
  closedOvertimeRegister,
  computePeriodOvertime,
  extraWorkOutside,
  settingMonths,
  overtimeRegister,
  periodsFor,
  preCloseChecks,
  setPeriodCloseClockOverride,
  trustedSession,
  verifyOvertimeRegister,
} from './index';
import { registerPeriodCloseLock } from './lock';
import { overtimeStanding } from './overtime-standing';
import { periodRow } from './periods';
import { buildSnapshotFigures, writeSnapshot } from './snapshot';
import { loadPeriodState } from './state';
import {
  addEmployeeLogin,
  addWorkedDay,
  createTeamFixture,
  seedPeriodCloseForTest,
  TEST_PERIOD,
  workingDays,
  type TeamFixture,
} from './testing';

/*
 * What someone eligible for statutory overtime is owed beside the pay: consent in both directions, the
 * quarterly ceiling, the register HR verifies, and the rest day. asha is eligible, bala exempt and
 * chetan has no class. Invented people; the period is 26 September to 25 October 2026. The tests run
 * in order.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const NOW = at('2026-10-28', '10:00');
// Followed by six working days: the week passes its hours.
const SUNDAY = '2026-10-11';
// Worked long, so that the late request HR passes has overtime behind it.
const LONG = '2026-10-08';
// Also worked long: more than the minutes approved for it.
const CAPPED = '2026-10-19';

describe.skipIf(!gate.available)('overtime of the eligible (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let other: Actor;
  let lead: Actor;
  let asha: Actor;
  let bala: Actor;
  let periodId: string;

  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const approve = async (actor: Actor, entityId: string, when: Date) => {
    const [request] = await t.client.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entityId))
      .orderBy(desc(approvalRequests.createdAt));
    return as(actor, (s) => approveRequest(s, request!.id, { comment: null }, { now: when }));
  };
  const row = async (id: string) =>
    (
      await t.client.db
        .select()
        .from(attendanceDutyRequests)
        .where(eq(attendanceDutyRequests.id, id))
    )[0]!;
  const counted = async (date: string) =>
    (await as(hr, (s) => countingDutyRequests(s, [fx.persons.asha], date, date))).size;
  const propose = (workDate: string, kind: 'overtime' | 'off_day', when: Date) =>
    as(lead, (s) =>
      proposeDuty(
        s,
        {
          personId: fx.persons.asha,
          workDate,
          kind,
          plannedMinutes: kind === 'off_day' ? 480 : 120,
          reason: 'Grid connection.',
        },
        { now: when },
      ),
    );
  const answer = (actor: Actor, id: string, accept: boolean, when: Date) =>
    as(actor, (s) => answerDutyProposal(s, { id, accept }, { now: when }));
  const ask = (workDate: string, when: Date, plannedMinutes = 120) =>
    as(asha, (s) =>
      requestDuty(
        s,
        { workDate, kind: 'overtime', plannedMinutes, reason: 'Grid connection.' },
        { now: when },
      ),
    );
  const shown = async () =>
    (await as(hr, (s) => overtimeRegister(s, { periodId }, { now: NOW }))).hash;
  /** Verifies what is on the screen at that moment. */
  const verify = async (actor: Actor, when: Date, hash?: string) => {
    const seen = hash ?? (await shown());
    return as(actor, (s) => verifyOvertimeRegister(s, { periodId, hash: seen }, { now: when }));
  };
  const waiting = async () =>
    (await as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }))).checks.find(
      (c) => c.key === 'register_unverified',
    )?.count ?? 0;

  /** The company's choices as approved on a day: what is given, over everything off. */
  const choose = async (choices: Partial<OvertimeRules>, approvedOn = '2026-09-01') => {
    const [chosen] = await t.client.db
      .insert(companyChangeRequests)
      .values({
        orgId: t.orgId,
        subject: 'setting',
        kind: 'update',
        label: 'Overtime rules',
        payload: { overtimeRules: { ...DEFAULT_OVERTIME_RULES, ...choices } },
        effectiveOn: approvedOn,
        createdBy: (await t.actor('admin')).userId,
      })
      .returning({ id: companyChangeRequests.id });
    await t.client.db
      .update(companyChangeRequests)
      .set({ status: 'approved', decidedAt: new Date(), decidedBy: hr.userId })
      .where(eq(companyChangeRequests.id, chosen!.id));
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    await seedPeopleRequests(t.client.db, t.orgId);
    registerLeaveSeams();
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'OTE' });
    const login = (key: 'lead' | 'asha' | 'bala' | 'head', roleKey: string) =>
      addEmployeeLogin(t, { name: fx.names[key], personId: fx.persons[key], roleKey });
    lead = await login('lead', 'hiring_manager');
    asha = await login('asha', 'employee');
    bala = await login('bala', 'employee');
    other = await login('head', 'hr_executive');
    hr = await t.actor('hradmin');
    const admin = await t.actor('admin');
    await t.client.db.insert(personOvertimeClasses).values(
      (
        [
          ['asha', 'eligible'],
          ['bala', 'exempt'],
        ] as const
      ).map(([key, overtimeClass]) => ({
        orgId: t.orgId,
        personId: fx.persons[key],
        overtimeClass,
        effectiveFrom: '2026-01-01',
        reason: 'Duties checked.',
        status: 'approved' as const,
        decidedAt: at('2026-09-20', '12:00'),
        decidedBy: hr.userId,
        createdBy: admin.userId,
      })),
    );
    for (const key of ['asha', 'bala', 'chetan'] as const)
      for (const date of workingDays(TEST_PERIOD.from, TEST_PERIOD.to)) {
        if (key === 'chetan' && date < '2026-10-12') continue;
        const out = key === 'asha' && (date === LONG || date === CAPPED) ? '20:00' : '18:00';
        await addWorkedDay(t.client.db, t.orgId, fx.persons[key], date, '09:00', out);
      }
    await addWorkedDay(t.client.db, t.orgId, fx.persons.asha, SUNDAY, '09:00', '18:00');
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    periodId = period!.id;
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        {
          personIds: [fx.persons.asha, fx.persons.bala, fx.persons.chetan],
          from: TEST_PERIOD.from,
          to: TEST_PERIOD.to,
        },
        { now: NOW },
      ),
    );
  }, 300_000);
  afterAll(() => {
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(null);
    registerPeriodCloseLock();
    return t?.drop();
  });

  it('takes the worker’s own request as their consent', async () => {
    const asked = await ask('2026-10-13', at('2026-10-12', '09:00'));
    expect(await row(asked.id)).toMatchObject({ askedBy: 'worker', status: 'pending' });
    expect((await row(asked.id)).consentAt).not.toBeNull();
    await approve(lead, asked.id, at('2026-10-12', '18:00'));
    expect(await counted('2026-10-13')).toBe(1);
  });

  it('counts a manager’s proposal only once the worker accepts it themself', async () => {
    const { id } = await propose(SUNDAY, 'off_day', at('2026-10-02', '09:00'));
    expect(await row(id)).toMatchObject({ status: 'proposed', consentAt: null });
    expect(await counted(SUNDAY)).toBe(0);
    // Nobody else answers for them.
    await expect(answer(bala, id, true, at('2026-10-02', '10:00'))).rejects.toThrow();
    await answer(asha, id, true, at('2026-10-02', '12:00'));
    expect(await row(id)).toMatchObject({ status: 'approved', late: false });
    expect((await row(id)).consentAt).not.toBeNull();
    expect(await counted(SUNDAY)).toBe(1);
  });

  it('records a refusal, which counts for nothing', async () => {
    const { id } = await propose('2026-10-07', 'overtime', at('2026-10-06', '09:00'));
    await answer(asha, id, false, at('2026-10-06', '12:00'));
    expect(await row(id)).toMatchObject({ status: 'declined', consentAt: null });
    expect((await row(id)).declinedAt).not.toBeNull();
    expect(await counted('2026-10-07')).toBe(0);
    await expect(answer(asha, id, true, at('2026-10-06', '13:00'))).rejects.toThrow(
      'errors.attendance.dutyNotProposed',
    );
  });

  it('makes a proposal accepted after the work began a late one, for two approvers', async () => {
    const { id } = await propose('2026-10-08', 'overtime', at('2026-10-07', '09:00'));
    await answer(asha, id, true, at('2026-10-08', '23:00'));
    expect(await row(id)).toMatchObject({ status: 'pending', late: true });
    await approve(lead, id, at('2026-10-09', '10:00'));
    expect(await counted('2026-10-08')).toBe(0);
    await approve(hr, id, at('2026-10-09', '11:00'));
    expect(await counted('2026-10-08')).toBe(1);
  });

  it('counts no more than the minutes approved, as approved', async () => {
    const asked = await ask(CAPPED, at('2026-10-18', '09:00'), 31);
    await approve(lead, asked.id, at('2026-10-18', '18:00'));
    const view = await as(hr, (s) => overtimeRegister(s, { periodId }, { now: NOW }));
    expect(view.lines.find((l) => l.date === CAPPED)).toMatchObject({
      statutoryMinutes: 31,
    });
  });

  it('makes an eligible person’s overtime row as before, and measures the flag by the statute', async () => {
    // Nothing is switched on: the row holds the company's count of approved time, and no more.
    await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
    const [row] = await t.client.db
      .select()
      .from(periodCloseOvertime)
      .where(
        and(
          eq(periodCloseOvertime.periodId, periodId),
          eq(periodCloseOvertime.personId, fx.persons.asha),
        ),
      );
    expect(row!.countedMinutes).toBe(row!.days.reduce((sum, day) => sum + day.countedMinutes, 0));
    // Intended to differ: the quarter is the statute's, the lower of the two figures.
    expect(row!.statutory).toMatchObject({ limitMinutes: 7500, window: 'quarter' });
    expect(row!.statutory!.usedMinutes).toBe(row!.statutoryWork!.minutes);
  });

  it('fixes statutory overtime on the close for the eligible only', async () => {
    const built = await as(hr, async (s) => {
      const trusted = trustedSession(s);
      const state = await loadPeriodState(trusted, await periodRow(s, periodId), NOW);
      return buildSnapshotFigures(trusted, state);
    });
    const of = (id: string) => built.find((b) => b.personId === id)!;
    expect(of(fx.persons.asha).overtimeStatutory!.minutes).toBeGreaterThanOrEqual(480);
    // Beside the company's count, and nothing of it binding until the company says so.
    expect(of(fx.persons.asha).overtimeStatutory).toMatchObject({
      multipleHundredths: 200,
      statutoryFloor: false,
      statutoryHours: false,
    });
    expect(of(fx.persons.bala).overtimeStatutory).toBeNull();
    expect(of(fx.persons.chetan).overtimeStatutory).toBeNull();
  });

  it('applies a choice from the first period starting on or after its approval', async () => {
    const floorOnClose = async () => {
      const built = await as(hr, async (s) => {
        const trusted = trustedSession(s);
        const state = await loadPeriodState(trusted, await periodRow(s, periodId), NOW);
        return buildSnapshotFigures(trusted, state);
      });
      return built.find((b) => b.personId === fx.persons.asha)!.overtimeStatutory!.statutoryFloor;
    };
    // The period began on 26 September: approved the day after, it is not for this month.
    await choose({ statutoryFloor: true }, '2026-09-27');
    expect(await floorOnClose()).toBe(false);
    expect(await as(hr, (s) => settingMonths(trustedSession(s), '2026-09-27'))).toMatchObject({
      from: '2026-10-26',
      previousTo: '2026-10-25',
    });
    await choose({ statutoryFloor: true }, '2026-09-26');
    expect(await floorOnClose()).toBe(true);
    await choose({});
  });

  it('holds the close for a verified register, never verified by an approver of it', async () => {
    await choose({ registerRequired: true });
    expect(await waiting()).toBeGreaterThan(0);
    // HR passed a late request above, so another person verifies.
    await expect(verify(hr, NOW)).rejects.toThrow('errors.periodClose.registerApprover');
    await verify(other, NOW);
    expect(await waiting()).toBe(0);
    const view = await as(hr, (s) => overtimeRegister(s, { periodId }, { now: NOW }));
    expect(view.verification).toMatchObject({ stale: false });
    expect(view.lines.find((l) => l.date === SUNDAY)).toMatchObject({
      restDayDueBy: '2026-12-31',
    });
    // Both counts side by side: the week that passed its hours shows the statutory one.
    expect(view.lines.some((l) => (l.statutoryMinutes ?? 0) > l.overtimeMinutes)).toBe(true);
    expect(view.lines.every((l) => l.personId !== fx.persons.bala)).toBe(true);
    // The statutory count is HR's: the person themself reads the hours counted and rest days.
    const own = await as(asha, (s) => overtimeRegister(s, { periodId }, { now: NOW }));
    expect(own.lines.length).toBeGreaterThan(0);
    expect(own.lines.every((l) => l.statutoryMinutes === null && l.basis === null)).toBe(true);
    // Closed, it still reads as verified: what was stored hashes as it did when it was written.
    const open = eq(periodClosePeriods.id, periodId);
    const [before] = await t.client.db.select().from(periodClosePeriods).where(open);
    await t.client.db.update(periodClosePeriods).set({ status: 'closed' }).where(open);
    const closed = await as(hr, (s) => overtimeRegister(s, { periodId }, { now: NOW }));
    expect(closed.verification).toMatchObject({ stale: false });
    const exported = await as(hr, (s) => closedOvertimeRegister(s, { periodId }, { now: NOW }));
    expect(exported.verification).toMatchObject({ stale: false });
    await t.client.db.update(periodClosePeriods).set({ status: before!.status }).where(open);
  });

  it('owes a rest day for the weekly off worked, given as a day off and never paid', async () => {
    const owed = async () => (await as(hr, (s) => restDays(s, { now: NOW }))).owed;
    expect(await owed()).toMatchObject([
      { personId: fx.persons.asha, workedOn: SUNDAY, dueBy: '2026-12-31', overdue: false },
    ]);
    // Past its window it holds the close only where the company has chosen that it does.
    const later = at('2027-01-05', '10:00');
    const overdue = async () => {
      setPeriodCloseClockOverride(() => later);
      const checks = await as(hr, (s) => preCloseChecks(s, { periodId }, { now: later }));
      setPeriodCloseClockOverride(() => NOW);
      return checks.checks.find((c) => c.key === 'rest_day_overdue')?.count ?? 0;
    };
    expect(await overdue()).toBe(0);
    // Still owed more than a year on: nothing not given drops off.
    const muchLater = await as(hr, (s) =>
      restDaysOwedTo(trustedSession(s), [fx.persons.asha], { now: at('2027-11-15', '10:00') }),
    );
    expect(muchLater.map((o) => o.workedOn)).toContain(SUNDAY);
    await choose({ registerRequired: true, restDayBinds: true });
    expect(await overdue()).toBe(1);
    // A day already worked is not one that can be given.
    const give = (takenOn: string) =>
      as(hr, (s) =>
        giveRestDay(s, { personId: fx.persons.asha, workedOn: SUNDAY, takenOn }, { now: NOW }),
      );
    const unseen = await shown();
    await expect(give('2026-10-14')).rejects.toThrow('errors.attendance.restDayNotWorkingDay');
    // With no attendance policy on the day, it cannot be worked out: nothing is recorded.
    const endPolicy = (to: string | null) =>
      t.client.db.transaction(async (tx) => {
        // Test data only: a rule version's end cannot move back through the product.
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx
          .update(ruleVersions)
          .set({ effectiveTo: to })
          .where(
            and(eq(ruleVersions.orgId, t.orgId), eq(ruleVersions.packKey, 'attendance_policy')),
          );
        // The triggers that would say the rules changed are off: said here, so no cached book serves.
        await tx
          .update(ruleRevisions)
          .set({ revision: sql`${ruleRevisions.revision} + 1` })
          .where(eq(ruleRevisions.orgId, t.orgId));
      });
    await endPolicy('2026-10-26');
    await expect(give('2026-10-27')).rejects.toThrow('errors.attendance.restDayNotWorkedOut');
    await endPolicy(null);
    // A public holiday or a day of leave still to come is off already.
    registerHolidayProvider(async () => [{ date: '2026-10-29', label: 'Invented holiday' }]);
    registerLeaveProvider(async () => [
      { personId: fx.persons.asha, date: '2026-10-30', portion: 'full', label: 'CL' },
    ]);
    for (const day of ['2026-10-29', '2026-10-30'])
      await expect(give(day)).rejects.toThrow('errors.attendance.restDayNotWorkingDay');
    registerLeaveSeams();
    await give('2026-10-27');
    expect(await owed()).toEqual([]);
    const [record] = await t.client.db
      .select({ dayType: attendanceDailyRecords.dayType })
      .from(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.personId, fx.persons.asha),
          eq(attendanceDailyRecords.workDate, '2026-10-27'),
        ),
      );
    expect(record!.dayType).toBe('weekly_off');
    // The register changed: it says by whom and when it was verified, and is verified again the
    // same way, by someone neither in it nor an approver of it.
    expect(await waiting()).toBeGreaterThan(0);
    // What was on the screen before the change is not what would be verified: refused.
    await expect(verify(other, NOW, unseen)).rejects.toThrow('errors.periodClose.registerChanged');
    const changed = await as(hr, (s) => overtimeRegister(s, { periodId }, { now: NOW }));
    expect(changed.verification).toMatchObject({ stale: true, byName: fx.names.head });
    await expect(verify(hr, NOW)).rejects.toThrow('errors.periodClose.registerApprover');
    const afterwards = at('2026-10-28', '11:00');
    await verify(other, afterwards);
    expect(await waiting()).toBe(0);
  });

  it('has a settlement wait for the month the last week ends in, and for requests waiting', async () => {
    const input = {
      personId: fx.persons.asha,
      legalEntityId: fx.entityId,
      upTo: '2026-10-28',
      includedPeriodId: periodId,
    };
    const outside = async () => as(hr, (s) => extraWorkOutside(trustedSession(s), input));
    await choose({ registerRequired: true, statutoryFloor: true });
    // A leaver's days after the month read are owed before anything has been asked for them.
    const month = eq(periodClosePeriods.id, periodId);
    const [was] = await t.client.db.select().from(periodClosePeriods).where(month);
    await t.client.db.update(periodClosePeriods).set({ status: 'closed' }).where(month);
    expect((await outside()).months).toEqual([
      expect.objectContaining({ from: '2026-10-26', later: true, minutes: 0, days: 0 }),
    ]);
    await t.client.db.update(periodClosePeriods).set({ status: was!.status }).where(month);
    // Approved for Sunday the 25th, the last day of the month: its week ends in the next one.
    await t.client.db.insert(attendanceDutyRequests).values({
      orgId: t.orgId,
      personId: fx.persons.asha,
      workDate: '2026-10-25',
      kind: 'off_day',
      plannedMinutes: 480,
      reason: 'Grid connection.',
      status: 'approved',
      consentAt: at('2026-10-20', '09:00'),
      decidedAt: at('2026-10-20', '12:00'),
    });
    const open = eq(periodClosePeriods.id, periodId);
    const [before] = await t.client.db.select().from(periodClosePeriods).where(open);
    await t.client.db.update(periodClosePeriods).set({ status: 'closed' }).where(open);
    // The month the figures read is closed: only the next, which no run takes a leaver into.
    expect((await outside()).months).toEqual([
      expect.objectContaining({ from: '2026-10-26', to: '2026-11-25', later: true }),
    ]);
    await t.client.db.update(periodClosePeriods).set({ status: before!.status }).where(open);
    await ask('2026-10-27', at('2026-10-26', '09:00'));
    expect((await outside()).pending).toEqual(['2026-10-27']);
  });

  it('shows the quarterly figure, and refuses past it only where the company has made it bind', async () => {
    // A past day approved with nothing recorded yet counts while its month is open.
    const used = async () =>
      (await as(hr, (s) =>
        overtimeStanding(trustedSession(s), {
          personId: fx.persons.asha,
          date: '2026-11-09',
          today: '2026-10-28',
        }),
      ))!.quarterUsedMinutes;
    const already = await used();
    await t.client.db.insert(attendanceDutyRequests).values({
      orgId: t.orgId,
      personId: fx.persons.asha,
      workDate: '2026-10-10',
      kind: 'off_day',
      plannedMinutes: 90,
      reason: 'Grid connection.',
      status: 'approved',
      consentAt: at('2026-10-01', '09:00'),
      decidedAt: at('2026-10-01', '12:00'),
    });
    expect(await used()).toBe(already + 90);
    // 144 hours approved for days still to come.
    for (let d = 2; d <= 7; d += 1)
      await t.client.db.insert(attendanceDutyRequests).values({
        orgId: t.orgId,
        personId: fx.persons.asha,
        workDate: `2026-11-0${d}`,
        kind: 'overtime',
        plannedMinutes: 1440,
        reason: 'Grid connection.',
        status: 'approved',
        consentAt: at('2026-10-01', '09:00'),
        decidedAt: at('2026-10-01', '12:00'),
      });
    const first = await ask('2026-11-09', NOW, 60);
    const facts = await as(hr, (s) => dutyRequestFacts(s, first.id, { now: NOW }));
    expect(facts!.standing!.quarterUsedMinutes).toBeGreaterThanOrEqual(8640);
    // Maharashtra's 125 hours a quarter, under the central 144.
    expect(facts!.standing).toMatchObject({ quarterLimitMinutes: 7500, ceilingBinds: false });
    await approve(lead, first.id, NOW);
    expect((await row(first.id)).status).toBe('approved');
    await choose({ ceilingBinds: true });
    const second = await ask('2026-11-10', NOW, 60);
    await expect(approve(lead, second.id, NOW)).rejects.toThrow(
      'errors.attendance.dutyOverQuarter',
    );
    expect((await row(second.id)).status).toBe('pending');
  });

  it('shows a rejected month as unpaid, and asks again when its statutory hours change', async () => {
    await choose({ statutoryFloor: true });
    const rowNow = async () => {
      await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
      return (
        await t.client.db
          .select()
          .from(periodCloseOvertime)
          .where(
            and(
              eq(periodCloseOvertime.periodId, periodId),
              eq(periodCloseOvertime.personId, fx.persons.asha),
            ),
          )
      )[0]!;
    };
    const before = await rowNow();
    expect(before.status).toBe('pending');
    const [request] = await t.client.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, before.id));
    await as(lead, (s) =>
      rejectRequest(s, request!.id, { comment: 'Not this month.' }, { now: NOW }),
    );
    const view = await as(hr, (s) => overtimeRegister(s, { periodId }, { now: NOW }));
    const hers = view.lines.filter((l) => l.personId === fx.persons.asha);
    expect(hers.some((l) => l.rejected)).toBe(true);
    expect(hers.every((l) => l.overtimeMinutes === 0)).toBe(true);
    // Worked out again with nothing new: still rejected.
    expect((await rowNow()).status).toBe('rejected');
    // A Sunday approved afterwards changes what the statute gives: a person decides again.
    const { id } = await propose('2026-10-18', 'off_day', at('2026-10-15', '09:00'));
    await answer(asha, id, true, at('2026-10-16', '09:00'));
    await addWorkedDay(t.client.db, t.orgId, fx.persons.asha, '2026-10-18', '09:00', '18:00');
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [fx.persons.asha], from: '2026-10-18', to: '2026-10-18' },
        { now: NOW },
      ),
    );
    const after = await rowNow();
    expect(after.status).toBe('pending');
    expect(after.statutoryWork!.minutes).toBeGreaterThan(before.statutoryWork!.minutes);
  });

  it('keeps whoever decided a month’s overtime figures from verifying its register', async () => {
    await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
    const [row] = await t.client.db
      .select({ id: periodCloseOvertime.id })
      .from(periodCloseOvertime)
      .where(
        and(
          eq(periodCloseOvertime.periodId, periodId),
          eq(periodCloseOvertime.personId, fx.persons.asha),
          eq(periodCloseOvertime.status, 'pending'),
        ),
      );
    const [request] = await t.client.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, row!.id));
    const admin = await t.actor('admin');
    await as(admin, (s) =>
      reassignApproval(s, { requestId: request!.id, toUserId: other.userId! }),
    );
    await as(other, (s) => approveRequest(s, request!.id, { comment: null }, { now: NOW }));
    await expect(verify(other, NOW)).rejects.toThrow('errors.periodClose.registerApprover');
  });

  it('reads a closed month’s register as the close kept it, not from today’s records', async () => {
    // Someone who decided nothing in it verifies it first, after every verification above.
    await verify(await t.actor('admin'), at('2026-10-28', '12:00'));
    const open = eq(periodClosePeriods.id, periodId);
    const [before] = await t.client.db.select().from(periodClosePeriods).where(open);
    await as(hr, async (s) => {
      const trusted = trustedSession(s);
      const state = await loadPeriodState(trusted, await periodRow(s, periodId), NOW);
      await writeSnapshot(trusted, state, {
        requestId: null,
        preparedBy: null,
        closedBy: hr.userId,
      });
    });
    await t.client.db
      .update(periodClosePeriods)
      .set({ status: 'closed', currentVersion: before!.currentVersion + 1 })
      .where(open);
    const kept = await as(hr, (s) => closedOvertimeRegister(s, { periodId }, { now: NOW }));
    expect(kept.lines.length).toBeGreaterThan(0);
    // A rest day given after the close shows on the closed month, and is no change to what was
    // verified.
    await as(hr, (s) =>
      giveRestDay(
        s,
        { personId: fx.persons.asha, workedOn: '2026-10-18', takenOn: '2026-11-03' },
        { now: NOW },
      ),
    );
    const rested = await as(hr, (s) => closedOvertimeRegister(s, { periodId }, { now: NOW }));
    expect(
      rested.lines.find((l) => l.personId === fx.persons.asha && l.date === '2026-10-18'),
    ).toMatchObject({ restDayTakenOn: '2026-11-03', restDayDueBy: null });
    expect(rested.verification).toMatchObject({ stale: false });
    // A record that changes afterwards (as a move between companies would drop one) changes nothing.
    await t.client.db
      .update(attendanceDailyRecords)
      .set({ workedMinutes: 0 })
      .where(eq(attendanceDailyRecords.personId, fx.persons.asha));
    const later = await as(hr, (s) => closedOvertimeRegister(s, { periodId }, { now: NOW }));
    expect(later.lines).toEqual(rested.lines);
    expect(later.verification).toMatchObject({ stale: false });
    await t.client.db
      .update(periodClosePeriods)
      .set({ status: before!.status, currentVersion: before!.currentVersion })
      .where(open);
  });

  it('waits for the earlier month whose holiday work counts against this one', async () => {
    const held = async () =>
      (await as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }))).checks.find(
        (c) => c.key === 'earlier_period_open',
      )?.count ?? 0;
    await choose({ statutoryFloor: true });
    // The week of 20 September ends on the first day of this month (the 4th Saturday, off): Sunday,
    // then five days of nine hours before the month begins. Fifty-three hours, five over.
    for (const day of ['20', '21', '22', '23', '24', '25'])
      await addWorkedDay(
        t.client.db,
        t.orgId,
        fx.persons.asha,
        `2026-09-${day}`,
        '09:00',
        day === '20' ? '18:00' : '19:00',
      );
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [fx.persons.asha], from: '2026-09-20', to: '2026-09-25' },
        { now: NOW },
      ),
    );
    await t.client.db.insert(attendanceDutyRequests).values({
      orgId: t.orgId,
      personId: fx.persons.asha,
      workDate: '2026-09-20',
      kind: 'off_day',
      plannedMinutes: 480,
      reason: 'Grid connection.',
      status: 'approved',
      consentAt: at('2026-09-18', '09:00'),
      decidedAt: at('2026-09-18', '12:00'),
    });
    expect(await held()).toBe(0);
    // Paid as holiday work in a month still open: what it pays is not yet known.
    await t.client.db.insert(attendanceHolidayClaims).values({
      orgId: t.orgId,
      personId: fx.persons.asha,
      workDate: '2026-09-20',
      dayKind: 'weekly_off',
      workedMinutes: 480,
      outcome: 'extra_pay',
      status: 'approved',
      decidedAt: at('2026-09-22', '10:00'),
    });
    expect(await held()).toBe(1);
    // With nothing statutory binding, or holiday work paid beside overtime, nothing is set against
    // it: the month does not wait.
    await choose({});
    expect(await held()).toBe(0);
    await choose({ statutoryFloor: true, weeklyOffMoney: 'both' });
    expect(await held()).toBe(0);
  });

  it('fails loudly on a stored choice it cannot read, never taking it as off', async () => {
    const [chosen] = await t.client.db
      .insert(companyChangeRequests)
      .values({
        orgId: t.orgId,
        subject: 'setting',
        kind: 'update',
        label: 'Overtime rules',
        payload: { overtimeRules: { statutoryFloor: 'yes' } },
        effectiveOn: '2027-06-01',
        createdBy: (await t.actor('admin')).userId,
      })
      .returning({ id: companyChangeRequests.id });
    await t.client.db
      .update(companyChangeRequests)
      .set({ status: 'approved', decidedAt: new Date(), decidedBy: hr.userId })
      .where(eq(companyChangeRequests.id, chosen!.id));
    await expect(overtimeRulesOn(t.client.db, t.orgId, '2027-07-01')).rejects.toThrow();
  });
});
