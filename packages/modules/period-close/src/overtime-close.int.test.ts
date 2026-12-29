import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  approvalWorkflows,
  attendanceDutyRequests,
  attendanceHolidayClaims,
  auditLog,
  employments,
  notifications,
  people,
  personOvertimeClasses,
  users,
} from '@solarhr/db';
import { approveRequest, sendBackRequest, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  answerDutyProposal,
  closeSentBackDuty,
  proposeDuty,
  recomputeForPeople,
  requestDuty,
  sentBackDutyRequests,
  setClockOverride,
} from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import {
  computePeriodOvertime,
  lineOverview,
  overtimeUncounted,
  periodsFor,
  preCloseChecks,
  prepareClose,
  setPeriodCloseClockOverride,
  signOff,
} from './index';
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
 * What holds a month's close over extra work, and how it is cleared: a request sent back and left (by
 * bala, who then leaves the company), and approved off-day work whose comp off claim could not be
 * raised. asha and bala are exempt; everyone on the
 * team works every working day, so nothing else is in the way. The tests run in order and the last
 * closes the month.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const NOW = at('2026-10-28', '10:00');

describe.skipIf(!gate.available)('closing a month with extra work (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let admin: Actor;
  let lead: Actor;
  let asha: Actor;
  let bala: Actor;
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
  const ask = (workDate: string, kind: 'overtime' | 'off_day', when: Date) =>
    as(asha, (s) =>
      requestDuty(
        s,
        { workDate, kind, plannedMinutes: 120, reason: 'Inverter commissioning.' },
        { now: when },
      ),
    );
  const checks = () => as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }));
  const check = async (key: string) => (await checks()).checks.find((c) => c.key === key);
  const claimOf = async (date: string) =>
    (
      await t.client.db
        .select()
        .from(attendanceHolidayClaims)
        .where(
          and(
            eq(attendanceHolidayClaims.personId, fx.persons.asha),
            eq(attendanceHolidayClaims.workDate, date),
          ),
        )
    )[0];
  const recompute = () =>
    as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [fx.persons.asha], from: TEST_PERIOD.from, to: TEST_PERIOD.to },
        { now: NOW },
      ),
    );

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    await seedPeopleRequests(t.client.db, t.orgId);
    registerLeaveSeams();
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'WPZ' });
    lead = await addEmployeeLogin(t, {
      name: fx.names.lead,
      personId: fx.persons.lead,
      roleKey: 'hiring_manager',
    });
    asha = await addEmployeeLogin(t, {
      name: fx.names.asha,
      personId: fx.persons.asha,
      roleKey: 'employee',
    });
    bala = await addEmployeeLogin(t, {
      name: fx.names.bala,
      personId: fx.persons.bala,
      roleKey: 'employee',
    });
    hr = await t.actor('hradmin');
    admin = await t.actor('admin');
    await t.client.db.insert(personOvertimeClasses).values(
      [fx.persons.asha, fx.persons.bala].map((personId) => ({
        orgId: t.orgId,
        personId,
        overtimeClass: 'exempt' as const,
        effectiveFrom: TEST_PERIOD.from,
        reason: 'Duties checked.',
        status: 'approved' as const,
        decidedAt: at('2026-09-20', '12:00'),
        decidedBy: hr.userId,
        createdBy: admin.userId,
      })),
    );
    for (const [key, personId] of Object.entries(fx.persons))
      for (const date of workingDays(TEST_PERIOD.from, TEST_PERIOD.to))
        // The holiday is left unworked: working it would put claims in the way of the close.
        if (date !== '2026-10-02' && (key !== 'chetan' || date >= '2026-10-12'))
          await addWorkedDay(t.client.db, t.orgId, personId, date, '09:00', '18:00');
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    periodId = period!.id;
    await recompute();
  }, 300_000);
  afterAll(() => {
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(null);
    return t?.drop();
  });

  it('lets HR, and nobody else, close a request sent back and left', async () => {
    const asked = await as(bala, (s) =>
      requestDuty(
        s,
        {
          workDate: '2026-10-04',
          kind: 'off_day',
          plannedMinutes: 120,
          reason: 'Inverter commissioning.',
        },
        { now: at('2026-10-05', '09:00') },
      ),
    );
    const request = await approvalOf(asked.id);
    await as(lead, (s) =>
      sendBackRequest(s, request.id, { comment: 'Say which block.' }, { now: NOW }),
    );
    expect((await check('duty_waiting'))?.items.map((i) => [i.personId, i.kind])).toContainEqual([
      fx.persons.bala,
      'duty_sent_back',
    ]);
    expect((await as(hr, (s) => sentBackDutyRequests(s))).map((r) => r.id)).toContain(asked.id);
    // bala leaves and the sign-in is gone: nobody can ask again or withdraw.
    await t.client.db
      .update(employments)
      .set({ endDate: '2026-10-15' })
      .where(eq(employments.personId, fx.persons.bala));
    await t.client.db.update(users).set({ status: 'disabled' }).where(eq(users.id, bala.userId!));
    await t.client.db.update(people).set({ userId: null }).where(eq(people.id, fx.persons.bala));
    const close = (actor: Actor, reason: string) =>
      as(actor, (s) => closeSentBackDuty(s, { id: asked.id, reason }, { now: NOW }));
    await expect(close(lead, 'Not asked again.')).rejects.toThrow('errors.core.accessDenied');
    await expect(close(asha, 'Not asked again.')).rejects.toThrow('errors.core.accessDenied');
    await expect(close(hr, ' ')).rejects.toThrow('errors.attendance.closeReason');

    await close(hr, 'Not asked again before the close.');
    const [row] = await t.client.db
      .select()
      .from(attendanceDutyRequests)
      .where(eq(attendanceDutyRequests.id, asked.id));
    expect(row!.status).toBe('rejected');
    expect((await approvalOf(asked.id)).status).toBe('withdrawn');
    const audit = await t.client.db.select().from(auditLog).where(eq(auditLog.entityId, asked.id));
    expect(audit.map((a) => a.action)).toContain('attendance.duty.close_sent_back');
    expect((await check('duty_waiting'))?.count).toBe(0);
    await expect(close(hr, 'Again.')).rejects.toThrow('errors.attendance.dutyNotSentBack');
  });

  it('tells the maker, where there is still someone to tell', async () => {
    const asked = await ask('2026-10-18', 'off_day', at('2026-10-19', '09:00'));
    const request = await approvalOf(asked.id);
    await as(lead, (s) =>
      sendBackRequest(s, request.id, { comment: 'Say which block.' }, { now: NOW }),
    );
    await as(hr, (s) =>
      closeSentBackDuty(s, { id: asked.id, reason: 'Not asked again.' }, { now: NOW }),
    );
    const told = await t.client.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, asha.userId!));
    expect(told.map((n) => n.eventKey)).toContain('attendance.duty.closed');
  });

  it('holds the close over approved off-day work whose claim could not be raised', async () => {
    const off = await ask('2026-10-11', 'off_day', at('2026-10-09', '12:00'));
    await approve(lead, off.id, at('2026-10-09', '13:00'));
    // Approved before the day; the route for claims is gone by the night the day is worked out.
    const routes = eq(approvalWorkflows.entityType, 'attendance.holiday_work');
    await t.client.db
      .update(approvalWorkflows)
      .set({ effectiveTo: new Date('2024-04-02T00:00:00Z') })
      .where(routes);
    await addWorkedDay(t.client.db, t.orgId, fx.persons.asha, '2026-10-11', '09:00', '15:30');
    // The check-out and nightly paths drop the recompute's summary: it is logged all the same.
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await recompute();
    expect(warned).toHaveBeenCalledWith(
      `[attendance] holiday-work claim not raised org=${t.orgId} days=1`,
    );
    warned.mockRestore();
    expect(await claimOf('2026-10-11')).toBeUndefined();
    const missing = await check('claim_missing');
    expect(missing?.blocking).toBe(true);
    expect(missing?.items.map((i) => [i.personId, i.date, i.kind])).toEqual([
      [fx.persons.asha, '2026-10-11', 'no_claim'],
    ]);
    expect(await as(hr, (s) => overtimeUncounted(s, { periodId }, { now: NOW }))).toContainEqual(
      expect.objectContaining({ date: '2026-10-11', reason: 'no_claim' }),
    );

    // With the route back, the checks work the day out again and the claim is raised.
    await t.client.db.update(approvalWorkflows).set({ effectiveTo: null }).where(routes);
    expect((await check('claim_missing'))?.count).toBe(0);
    await approve(lead, (await claimOf('2026-10-11'))!.id, NOW);
  });

  it('says why approved overtime counted nothing, without holding the close', async () => {
    const extra = await ask('2026-10-13', 'overtime', at('2026-10-12', '12:00'));
    await approve(lead, extra.id, at('2026-10-12', '13:00'));
    const uncounted = await check('approved_uncounted');
    expect(uncounted?.blocking).toBe(false);
    expect(uncounted?.items.map((i) => [i.date, i.kind])).toContainEqual(['2026-10-13', 'exempt']);
  });

  it('closes the month once nothing waits', async () => {
    await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
    for (let round = 0; round < 6; round += 1) {
      const view = await as(hr, (s) => lineOverview(s, { periodId }, { now: NOW }));
      const open = view.groups.filter(
        (g) => (g.state === 'ready' || g.state === 'partial') && g.blockedBy.length === 0,
      );
      if (open.length === 0) break;
      for (const group of open)
        await as(hr, (s) =>
          signOff(s, { periodId, groupKey: group.key, reason: 'Confirmed by HR.' }, { now: NOW }),
        );
    }
    // Proposed and never answered: listed, holding nothing, and lapsed by the close.
    const proposed = await as(lead, (s) =>
      proposeDuty(
        s,
        {
          personId: fx.persons.asha,
          workDate: '2026-10-25',
          kind: 'off_day',
          plannedMinutes: 120,
          reason: 'Inverter commissioning.',
        },
        { now: at('2026-10-20', '09:00') },
      ),
    );
    expect(await check('proposal_unanswered')).toMatchObject({ blocking: false, count: 1 });
    const before = await checks();
    expect(before.checks.filter((c) => c.blocking && c.count > 0)).toEqual([]);
    const close = await as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }));
    await approve(admin, close.id, NOW);
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    expect(period!.status).toBe('closed');
    const [row] = await t.client.db
      .select()
      .from(attendanceDutyRequests)
      .where(eq(attendanceDutyRequests.id, proposed.id));
    expect(row!.status).toBe('withdrawn');
    await expect(
      as(asha, (s) => answerDutyProposal(s, { id: proposed.id, accept: true }, { now: NOW })),
    ).rejects.toThrow('errors.attendance.dutyLapsed');
    const told = await t.client.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, asha.userId!));
    expect(told.map((n) => n.eventKey)).toContain('attendance.duty.lapsed');
  });
});
