import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, inArray } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  approvalWorkflows,
  approvalWorkflowSteps,
  attendanceDutyRequests,
  attendanceHolidayClaims,
  attendancePunches,
  attendanceShiftVersions,
  companyChangeRequests,
  periodCloseOvertime,
  personOvertimeClasses,
  roleAssignments,
  roles,
  users,
} from '@solarhr/db';
import {
  approveRequest,
  loadActor,
  resubmitRequest,
  sendBackRequest,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  countingDutyRequests,
  dutyRequestFacts,
  myDutyRequests,
  recomputeForPeople,
  registerPeriodLock,
  requestDuty,
  setClockOverride,
  type DailyRecord,
} from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { overtimeClassFacts } from '@solarhr/module-people';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import {
  computePeriodOvertime,
  periodsFor,
  preCloseChecks,
  setPeriodCloseClockOverride,
  trustedSession,
  unapprovedWork,
} from './index';
import { registerPeriodCloseLock } from './lock';
import { approvedUncounted } from './overtime';
import { periodRow } from './periods';
import { buildSnapshotFigures } from './snapshot';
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
 * Approval before extra work, through the approvals engine. asha is eligible, bala exempt, and
 * chetan joins on 12 October under a company default of exempt. The period is 26 September to 25
 * October 2026; each request and decision is made at a stated instant. The tests run in order.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const NOW = at('2026-10-28', '10:00');

describe.skipIf(!gate.available)('approval before extra work (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let lead: Actor;
  const staff = {} as Record<'asha' | 'bala' | 'chetan', Actor>;
  let periodId: string;

  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const approvalOf = async (entityId: string) => {
    const [row] = await t.client.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entityId))
      .orderBy(desc(approvalRequests.createdAt));
    return row!;
  };
  const approve = async (actor: Actor, entityId: string, when: Date) => {
    const request = await approvalOf(entityId);
    return as(actor, (s) => approveRequest(s, request.id, { comment: null }, { now: when }));
  };
  const sendBack = async (entityId: string, when: Date) => {
    const request = await approvalOf(entityId);
    return as(lead, (s) =>
      sendBackRequest(s, request.id, { comment: 'Say which block.' }, { now: when }),
    );
  };
  const ask = (
    who: 'asha' | 'bala' | 'chetan',
    workDate: string,
    kind: 'overtime' | 'off_day',
    when: Date,
    plannedMinutes = 120,
  ) =>
    as(staff[who], (s) =>
      requestDuty(
        s,
        { workDate, kind, plannedMinutes, reason: 'Inverter commissioning.' },
        { now: when },
      ),
    );
  const requestRow = async (id: string) =>
    (
      await t.client.db
        .select()
        .from(attendanceDutyRequests)
        .where(eq(attendanceDutyRequests.id, id))
    )[0]!;
  const claimsOf = (personId: string, date: string) =>
    t.client.db
      .select()
      .from(attendanceHolidayClaims)
      .where(
        and(
          eq(attendanceHolidayClaims.personId, personId),
          eq(attendanceHolidayClaims.workDate, date),
        ),
      );
  const counted = async (personId: string, date: string) =>
    (await as(hr, (s) => countingDutyRequests(s, [personId], date, date))).size;
  /** An approved request written as history, decided at an instant of the test's choosing. */
  const approvedRow = (
    personId: string,
    workDate: string,
    kind: 'overtime' | 'off_day',
    decidedAt: Date,
  ) =>
    t.client.db.insert(attendanceDutyRequests).values({
      orgId: t.orgId,
      personId,
      workDate,
      kind,
      plannedMinutes: 120,
      reason: 'Inverter commissioning.',
      status: 'approved',
      decidedAt,
    });
  const day = (key: 'asha' | 'bala' | 'chetan', date: string, from: string, to: string) =>
    addWorkedDay(t.client.db, t.orgId, fx.persons[key], date, from, to);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    await seedPeopleRequests(t.client.db, t.orgId);
    registerLeaveSeams();
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'WPA' });
    lead = await addEmployeeLogin(t, {
      name: fx.names.lead,
      personId: fx.persons.lead,
      roleKey: 'hiring_manager',
    });
    for (const key of ['asha', 'bala', 'chetan'] as const)
      staff[key] = await addEmployeeLogin(t, {
        name: fx.names[key],
        personId: fx.persons[key],
        roleKey: 'employee',
      });
    hr = await t.actor('hradmin');
    const admin = await t.actor('admin');

    await t.client.db.insert(personOvertimeClasses).values(
      (
        [
          ['asha', 'eligible', '2026-01-01'],
          ['bala', 'exempt', TEST_PERIOD.from],
        ] as const
      ).map(([key, overtimeClass, effectiveFrom]) => ({
        orgId: t.orgId,
        personId: fx.persons[key],
        overtimeClass,
        effectiveFrom,
        reason: 'Duties checked.',
        status: 'approved' as const,
        decidedAt: at('2026-09-20', '12:00'),
        decidedBy: hr.userId,
        createdBy: admin.userId,
      })),
    );
    // The company's default, chosen before chetan joined: proposed, then approved by another.
    const [chosen] = await t.client.db
      .insert(companyChangeRequests)
      .values({
        orgId: t.orgId,
        subject: 'setting',
        kind: 'update',
        label: 'Overtime class of new joiners',
        payload: { overtimeDefaultClass: 'exempt' },
        effectiveOn: '2026-09-01',
        createdBy: admin.userId,
      })
      .returning({ id: companyChangeRequests.id });
    await t.client.db
      .update(companyChangeRequests)
      .set({ status: 'approved', decidedAt: at('2026-09-01', '12:00'), decidedBy: hr.userId })
      .where(eq(companyChangeRequests.id, chosen!.id));

    const LONG = ['2026-10-13', '2026-10-20', '2026-10-21', '2026-10-22'];
    for (const date of workingDays(TEST_PERIOD.from, TEST_PERIOD.to)) {
      await day('asha', date, '09:00', LONG.includes(date) ? '19:15' : '18:00');
      await day('bala', date, '09:00', '18:00');
      if (date >= '2026-10-12')
        await day('chetan', date, '09:00', date === '2026-10-14' ? '19:15' : '18:00');
    }
    // An early Sunday start, and Sundays worked with nothing asked.
    await day('asha', '2026-09-27', '05:00', '13:00');
    await day('bala', '2026-09-27', '05:00', '13:00');
    await day('bala', '2026-10-04', '09:00', '15:30');
    await day('bala', '2026-10-11', '09:00', '15:30');
    await day('chetan', '2026-10-18', '09:00', '15:30');
    await approvedRow(fx.persons.chetan, '2026-10-18', 'off_day', at('2026-10-16', '12:00'));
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

  it('gives comp off for a day already worked as soon as a late request is approved', async () => {
    expect(await claimsOf(fx.persons.bala, '2026-10-04')).toEqual([]);
    const asked = await ask('bala', '2026-10-04', 'off_day', at('2026-10-05', '09:00'));
    expect(asked.late).toBe(true);
    await approve(lead, asked.id, at('2026-10-08', '10:00'));
    await approve(hr, asked.id, at('2026-10-08', '11:00'));
    expect(
      (await claimsOf(fx.persons.bala, '2026-10-04')).map((c) => [c.outcome, c.status]),
    ).toEqual([['comp_off', 'pending']]);
  });

  it('refuses to approve a day of a closed month', async () => {
    const asked = await ask('bala', '2026-10-11', 'off_day', at('2026-10-12', '09:00'));
    registerPeriodLock((_s, query) => Promise.resolve(query.date === '2026-10-11'));
    await expect(approve(lead, asked.id, at('2026-10-13', '10:00'))).rejects.toThrow(
      'errors.attendance.dutyPeriodClosed',
    );
    registerPeriodCloseLock();
    expect((await requestRow(asked.id)).status).toBe('pending');
  });

  it('sends an approval given after the work began on to HR, and says approved only then', async () => {
    const asked = await ask('asha', '2026-10-20', 'overtime', at('2026-10-19', '18:00'));
    expect(asked.late).toBe(false);
    // Overtime starts when the shift ends: a yes late that evening comes after it.
    await approve(lead, asked.id, at('2026-10-20', '23:00'));
    expect(await requestRow(asked.id)).toMatchObject({ status: 'pending', late: true });
    const mine = await as(staff.asha, (s) => myDutyRequests(s));
    expect(mine.find((r) => r.id === asked.id)).toMatchObject({ waitingFor: 'hr' });
    expect(await counted(fx.persons.asha, '2026-10-20')).toBe(0);
    await approve(hr, asked.id, at('2026-10-20', '23:30'));
    expect((await requestRow(asked.id)).status).toBe('approved');
    expect(await counted(fx.persons.asha, '2026-10-20')).toBe(1);
  });

  it('needs only the manager when the yes comes before the work', async () => {
    const asked = await ask('asha', '2026-10-22', 'overtime', at('2026-10-21', '12:00'));
    await approve(lead, asked.id, at('2026-10-21', '18:00'));
    expect(await requestRow(asked.id)).toMatchObject({ status: 'approved', late: false });
    expect(await counted(fx.persons.asha, '2026-10-22')).toBe(1);
  });

  it('counts a yes given during the day, before the overtime starts', async () => {
    const asked = await ask('asha', '2026-10-15', 'overtime', at('2026-10-15', '08:00'));
    expect(asked.late).toBe(false);
    // Punched in at nine; approved at eleven, hours before the shift ends.
    const facts = await as(lead, (s) =>
      dutyRequestFacts(s, asked.id, { now: at('2026-10-15', '11:00') }),
    );
    expect(facts).toMatchObject({
      workDate: '2026-10-15',
      duty: 'overtime',
      plannedMinutes: 120,
      reason: 'Inverter commissioning.',
      lateness: null,
    });
    expect(await as(staff.bala, (s) => dutyRequestFacts(s, asked.id))).toBeNull();
    await approve(lead, asked.id, at('2026-10-15', '11:00'));
    expect(await requestRow(asked.id)).toMatchObject({ status: 'approved', late: false });
    expect(await counted(fx.persons.asha, '2026-10-15')).toBe(1);
  });

  it('does not take a check-out from the night before as the start of an off day', async () => {
    await t.client.db.insert(attendancePunches).values({
      orgId: t.orgId,
      personId: fx.persons.asha,
      punchedAt: at('2026-10-11', '05:00'),
      direction: 'out',
      kind: 'office',
      source: 'system',
      idempotencyKey: 'night-out',
    });
    await approvedRow(fx.persons.asha, '2026-10-11', 'off_day', at('2026-10-11', '08:00'));
    expect(await counted(fx.persons.asha, '2026-10-11')).toBe(1);
  });

  it('works overtime out again when an approval arrives after it was worked out', async () => {
    const row = async () =>
      (
        await t.client.db
          .select()
          .from(periodCloseOvertime)
          .where(eq(periodCloseOvertime.personId, fx.persons.asha))
      )[0]!;
    await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
    expect((await row()).countedMinutes).toBe(150);
    const asked = await ask('asha', '2026-10-13', 'overtime', at('2026-10-14', '09:00'));
    await approve(lead, asked.id, at('2026-10-27', '10:00'));
    await approve(hr, asked.id, at('2026-10-27', '11:00'));
    expect(await row()).toMatchObject({ countedMinutes: 225, status: 'pending' });
    const checks = await as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }));
    expect(
      checks.checks.find((c) => c.key === 'overtime_pending')?.items.map((i) => i.personId),
    ).toContain(fx.persons.asha);
  });

  it('counts overtime up to the minutes approved, and lists the rest as unapproved', async () => {
    const asked = await ask('asha', '2026-10-21', 'overtime', at('2026-10-22', '09:00'), 30);
    await approve(lead, asked.id, at('2026-10-27', '12:00'));
    await approve(hr, asked.id, at('2026-10-27', '13:00'));
    const [row] = await t.client.db
      .select()
      .from(periodCloseOvertime)
      .where(eq(periodCloseOvertime.personId, fx.persons.asha));
    expect(row!.countedMinutes).toBe(255);
    expect(row!.days.find((d) => d.date === '2026-10-21')).toMatchObject({
      rawMinutes: 75,
      countedMinutes: 30,
    });
    const listed = await as(hr, (s) => unapprovedWork(s, { from: '2026-10-21', to: '2026-10-21' }));
    expect(listed.items.filter((i) => i.personId === fx.persons.asha)).toMatchObject([
      { kind: 'overtime', minutes: 45, beyondApproved: true },
    ]);
  });

  it('classes a mid-period joiner the same for overtime, the close and comp off', async () => {
    const built = await as(hr, async (s) => {
      const trusted = trustedSession(s);
      return buildSnapshotFigures(
        trusted,
        await loadPeriodState(trusted, await periodRow(s, periodId), NOW),
      );
    });
    expect(built.find((b) => b.personId === fx.persons.chetan)).toMatchObject({
      overtimeClass: 'exempt',
      overtimeMinutes: 0,
    });
    expect((await claimsOf(fx.persons.chetan, '2026-10-18')).map((c) => c.outcome)).toEqual([
      'comp_off',
    ]);
  });

  it('shows the approver the default class of someone who joined after the change starts', async () => {
    // A change from the period's first day, sixteen days before chetan joined.
    const [proposal] = await t.client.db
      .insert(personOvertimeClasses)
      .values({
        orgId: t.orgId,
        personId: fx.persons.chetan,
        overtimeClass: 'eligible',
        effectiveFrom: TEST_PERIOD.from,
        reason: 'Works on the tools.',
      })
      .returning({ id: personOvertimeClasses.id });
    expect(await as(hr, (s) => overtimeClassFacts(s, proposal!.id))).toMatchObject({
      from: 'exempt',
      to: 'eligible',
    });
    await t.client.db
      .delete(personOvertimeClasses)
      .where(eq(personOvertimeClasses.id, proposal!.id));
  });

  it('lists approved work that counted nothing for want of an overtime policy', async () => {
    // The demo policy starts on 1 April 2026: in March the grade has none.
    await approvedRow(fx.persons.asha, '2026-03-10', 'overtime', at('2026-03-09', '18:00'));
    const record = {
      workDate: '2026-03-10',
      dayType: 'working',
      workedMinutes: 600,
      expectedMinutes: 480,
      gradeCode: 'L7',
    } as DailyRecord;
    const found = await as(hr, (s) =>
      approvedUncounted(
        trustedSession(s),
        { fromDate: '2026-02-26', toDate: '2026-03-25' },
        new Map([[fx.persons.asha, [record]]]),
        '2026-10-28',
      ),
    );
    expect(found).toEqual([
      { personId: fx.persons.asha, date: '2026-03-10', kind: 'overtime', reason: 'no_policy' },
    ]);
  });

  it('counts a punch before half past five in the morning on the first day asked about', async () => {
    const before = await ask('bala', '2026-09-27', 'off_day', at('2026-09-26', '12:00'));
    expect(before.late).toBe(false);
    await approve(lead, before.id, at('2026-09-27', '08:00'));
    expect(await requestRow(before.id)).toMatchObject({ status: 'pending', late: true });
    const asked = await ask('asha', '2026-09-27', 'off_day', at('2026-09-27', '08:00'));
    expect(asked.late).toBe(true);
  });

  it('keeps the start a decision was judged by when the roster is corrected afterwards', async () => {
    const asked = await ask('asha', '2026-10-16', 'overtime', at('2026-10-16', '08:00'));
    await approve(lead, asked.id, at('2026-10-16', '16:00'));
    expect((await requestRow(asked.id)).workStartAt).not.toBeNull();
    const shifts = await t.client.db.select().from(attendanceShiftVersions);
    await t.client.db
      .update(attendanceShiftVersions)
      .set({ endTime: '15:00' })
      .where(eq(attendanceShiftVersions.orgId, t.orgId));
    expect(await counted(fx.persons.asha, '2026-10-16')).toBe(1);
    const facts = await as(lead, (s) => dutyRequestFacts(s, asked.id));
    expect(facts).toMatchObject({ lateness: null });
    for (const shift of shifts)
      await t.client.db
        .update(attendanceShiftVersions)
        .set({ endTime: shift.endTime })
        .where(eq(attendanceShiftVersions.id, shift.id));
  });

  it('takes a yes given on the day back once a check-in recorded later shows the work had begun', async () => {
    // Asked at eight with no check-in yet, approved at seven that evening.
    const asked = await ask('asha', '2026-10-25', 'off_day', at('2026-10-25', '08:00'));
    await approve(lead, asked.id, at('2026-10-25', '19:00'));
    expect(await requestRow(asked.id)).toMatchObject({ status: 'approved', late: false });
    expect(await counted(fx.persons.asha, '2026-10-25')).toBe(1);
    // A correction then records that the day was worked from nine to five.
    await day('asha', '2026-10-25', '09:00', '17:00');
    expect(await counted(fx.persons.asha, '2026-10-25')).toBe(0);
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [fx.persons.asha], from: '2026-10-25', to: '2026-10-25' },
        { now: NOW },
      ),
    );
    expect(await claimsOf(fx.persons.asha, '2026-10-25')).toEqual([]);
    const listed = await as(hr, (s) => unapprovedWork(s, { from: '2026-10-25', to: '2026-10-25' }));
    expect(listed.items.filter((w) => w.personId === fx.persons.asha)).toMatchObject([
      { why: 'began_first' },
    ]);
    const again = await ask('asha', '2026-10-25', 'off_day', at('2026-10-26', '09:00'));
    expect(again.late).toBe(true);
    expect((await requestRow(asked.id)).status).toBe('withdrawn');
  });

  it('lets someone ask again after a request is sent back', async () => {
    const first = await ask('bala', '2026-10-18', 'off_day', at('2026-10-16', '12:00'));
    await sendBack(first.id, at('2026-10-16', '15:00'));
    const again = await ask('bala', '2026-10-18', 'off_day', at('2026-10-16', '16:00'));
    expect(again.id).not.toBe(first.id);
    expect((await requestRow(first.id)).status).toBe('withdrawn');
    expect((await approvalOf(first.id)).status).toBe('withdrawn');
  });

  it('judges a resubmitted request by when it is finally approved', async () => {
    const asked = await ask('asha', '2026-10-18', 'off_day', at('2026-10-16', '12:00'));
    await sendBack(asked.id, at('2026-10-16', '15:00'));
    const request = await approvalOf(asked.id);
    await as(staff.asha, (s) =>
      resubmitRequest(s, request.id, {}, { now: at('2026-10-17', '09:00') }),
    );
    expect((await requestRow(asked.id)).status).toBe('pending');
    await approve(lead, asked.id, at('2026-10-19', '10:00'));
    expect(await requestRow(asked.id)).toMatchObject({ status: 'pending', late: true });
  });

  it('keeps the newest unapproved days when the list is cut, and says it was', async () => {
    const all = await as(hr, (s) =>
      unapprovedWork(s, { from: TEST_PERIOD.from, to: TEST_PERIOD.to }),
    );
    expect(all.truncated).toBe(false);
    const cut = await as(hr, (s) =>
      unapprovedWork(s, { from: TEST_PERIOD.from, to: TEST_PERIOD.to }, { limit: 1 }),
    );
    expect(cut.truncated).toBe(true);
    expect(cut.items.every((i) => i.date === all.items[0]!.date)).toBe(true);
  });

  it('keeps a request as it was asked and decided, whatever the app tries', async () => {
    const [done] = await t.client.db
      .select()
      .from(attendanceDutyRequests)
      .where(eq(attendanceDutyRequests.status, 'approved'))
      .limit(1);
    const mine = eq(attendanceDutyRequests.id, done!.id);
    await expect(
      as(hr, (s) => s.tx.update(attendanceDutyRequests).set({ plannedMinutes: 600 }).where(mine)),
    ).rejects.toThrow();
    await expect(as(hr, (s) => s.tx.delete(attendanceDutyRequests).where(mine))).rejects.toThrow();
    await expect(
      as(hr, (s) =>
        s.tx.insert(attendanceDutyRequests).values({ ...done!, id: undefined, kind: 'off_day' }),
      ),
    ).rejects.toThrow();
  });

  it('takes two different people to pass a late request', async () => {
    // The manager is also an HR administrator.
    const [role] = await t.client.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, t.orgId), eq(roles.key, 'hr_admin')));
    await t.client.db.insert(roleAssignments).values({
      orgId: t.orgId,
      userId: lead.userId!,
      roleId: role!.id,
      scopeType: 'all',
      effectiveFrom: '2026-01-01',
    });
    const both = await loadActor(t.client.db, { orgId: t.orgId, userId: lead.userId! });
    const asked = await ask('bala', '2026-09-27', 'overtime', at('2026-10-26', '09:00'));
    expect(asked.late).toBe(true);
    await approve(both, asked.id, at('2026-10-26', '10:00'));
    // The HR step is waiting, with HR administrators on it and not the one who already said yes.
    const request = await approvalOf(asked.id);
    const assigned = await t.client.db
      .select({ approverId: approvalAssignments.approverId })
      .from(approvalAssignments)
      .where(
        and(
          eq(approvalAssignments.requestId, request.id),
          eq(approvalAssignments.status, 'pending'),
        ),
      );
    expect(assigned.map((x) => x.approverId)).toContain(hr.userId);
    expect(assigned.map((x) => x.approverId)).not.toContain(lead.userId);
    await expect(approve(both, asked.id, at('2026-10-26', '10:05'))).rejects.toThrow(
      'errors.approvals.notAnApprover',
    );
    expect((await requestRow(asked.id)).status).toBe('pending');
  });

  it('holds the close while a request is undecided, and takes none for a closed month', async () => {
    const checks = await as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }));
    const waiting = checks.checks.find((c) => c.key === 'duty_waiting');
    expect(waiting?.blocking).toBe(true);
    expect(waiting?.items.map((i) => [i.personId, i.date])).toContainEqual([
      fx.persons.bala,
      '2026-10-11',
    ]);
    registerPeriodLock((_s, query) => Promise.resolve(query.date === '2026-10-24'));
    await expect(ask('bala', '2026-10-24', 'overtime', at('2026-10-26', '09:00'))).rejects.toThrow(
      'errors.attendance.dutyPeriodClosed',
    );
    registerPeriodCloseLock();
  });

  it('refuses a yes that would leave nothing to show for the day', async () => {
    // No attendance policy for the grade that far back: the day cannot be worked out.
    const early = await ask('asha', '2026-03-08', 'off_day', at('2026-10-26', '09:00'));
    await approve(lead, early.id, at('2026-10-26', '10:00'));
    await expect(approve(hr, early.id, at('2026-10-26', '11:00'))).rejects.toThrow(
      'errors.attendance.dutyDayNotWorkedOut',
    );
    expect((await requestRow(early.id)).status).toBe('pending');

    // With no route for holiday-work claims, comp off could not be raised.
    const routes = eq(approvalWorkflows.entityType, 'attendance.holiday_work');
    await t.client.db
      .update(approvalWorkflows)
      .set({ effectiveTo: new Date('2024-04-02T00:00:00Z') })
      .where(routes);
    await day('asha', '2026-10-04', '09:00', '15:30');
    const asked = await ask('asha', '2026-10-04', 'off_day', at('2026-10-26', '09:00'));
    await approve(lead, asked.id, at('2026-10-26', '10:00'));
    await expect(approve(hr, asked.id, at('2026-10-26', '11:00'))).rejects.toThrow(
      'errors.attendance.dutyNoClaim',
    );
    expect((await requestRow(asked.id)).status).toBe('pending');
    await t.client.db.update(approvalWorkflows).set({ effectiveTo: null }).where(routes);
  });

  it('never passes a late request where the only HR administrator is the manager', async () => {
    const [role] = await t.client.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, t.orgId), eq(roles.key, 'hr_admin')));
    const others = (
      await t.client.db
        .select({ id: roleAssignments.userId })
        .from(roleAssignments)
        .where(eq(roleAssignments.roleId, role!.id))
    )
      .map((x) => x.id)
      .filter((id) => id !== lead.userId);
    await t.client.db.update(users).set({ status: 'disabled' }).where(inArray(users.id, others));
    const both = await loadActor(t.client.db, { orgId: t.orgId, userId: lead.userId! });
    const asked = await ask('bala', '2026-10-03', 'overtime', at('2026-10-26', '09:00'));
    await approve(both, asked.id, at('2026-10-26', '10:00'));
    await expect(approve(both, asked.id, at('2026-10-26', '10:05'))).rejects.toThrow();
    expect((await requestRow(asked.id)).status).toBe('pending');
    const request = await approvalOf(asked.id);
    const assigned = await t.client.db
      .select({ approverId: approvalAssignments.approverId })
      .from(approvalAssignments)
      .where(
        and(
          eq(approvalAssignments.requestId, request.id),
          eq(approvalAssignments.status, 'pending'),
        ),
      );
    // Somebody else holds it: an organisation administrator stands in.
    expect(assigned.length).toBeGreaterThan(0);
    expect(assigned.map((x) => x.approverId)).not.toContain(lead.userId);
    await t.client.db.update(users).set({ status: 'active' }).where(inArray(users.id, others));
  });

  it('counts a late request only when two different people approved it', async () => {
    // An administrator takes HR's step out of the route.
    const [route] = await t.client.db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(eq(approvalWorkflows.entityType, 'attendance.duty_request'));
    await t.client.db
      .delete(approvalWorkflowSteps)
      .where(
        and(
          eq(approvalWorkflowSteps.workflowId, route!.id),
          eq(approvalWorkflowSteps.stepOrder, 2),
        ),
      );
    const asked = await ask('bala', '2026-10-25', 'off_day', at('2026-10-26', '09:00'));
    expect(asked.late).toBe(true);
    await approve(lead, asked.id, at('2026-10-26', '10:00'));
    expect((await requestRow(asked.id)).status).toBe('approved');
    expect(await counted(fx.persons.bala, '2026-10-25')).toBe(0);
    const mine = await as(staff.bala, (s) => myDutyRequests(s));
    expect(mine.find((r) => r.id === asked.id)).toMatchObject({ counts: false });
    const again = await ask('bala', '2026-10-25', 'off_day', at('2026-10-26', '12:00'));
    expect((await requestRow(asked.id)).status).toBe('withdrawn');
    expect(again.id).not.toBe(asked.id);
  });
});
