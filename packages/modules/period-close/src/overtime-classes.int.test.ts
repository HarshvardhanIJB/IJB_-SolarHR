import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDutyRequests,
  attendanceHolidayClaims,
  companyChangeRequests,
  periodCloseOvertime,
  personOvertimeClasses,
} from '@solarhr/db';
import {
  approveRequest,
  overtimeDefaultOn,
  proposeOvertimeDefault,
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
  recomputeForPeople,
  requestDuty,
  setClockOverride,
} from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import {
  overtimeClassesOn,
  overtimeClassFacts,
  proposeOvertimeClass,
} from '@solarhr/module-people';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import {
  computePeriodOvertime,
  listOvertime,
  periodsFor,
  previewPayableDays,
  setPeriodCloseClockOverride,
  unapprovedWork,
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
 * Overtime classes: asha is eligible, bala exempt. 28 October 2026, 10:00, after the period from 26
 * September to 25 October. Sunday 4 and Sunday 11 October are worked. The tests run in order.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const NOW = at('2026-10-28', '10:00');
const PRIOR = '2026-10-06';
const AFTER = '2026-10-08';
const SUNDAY_ASKED = '2026-10-04';
const SUNDAY_UNASKED = '2026-10-11';
/** Gandhi Jayanti, a holiday among the weekdays both of them work, and nobody had approved it. */
const HOLIDAY = '2026-10-02';

describe.skipIf(!gate.available)('overtime classes (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let admin: Actor;
  let lead: Actor;
  let asha: Actor;
  let periodId: string;

  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const approvalOf = async (entityId: string) => {
    const [row] = await t.client.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(and(eq(approvalRequests.entityId, entityId), eq(approvalRequests.status, 'pending')));
    return row?.id;
  };
  const approve = async (actor: Actor, entityId: string) => {
    const request = await approvalOf(entityId);
    return as(actor, (s) => approveRequest(s, request!, { comment: null }, { now: NOW }));
  };
  /** A decided record, written on the owner connection as history (the guard is for the product). */
  const classed = (personId: string, overtimeClass: 'eligible' | 'exempt') =>
    t.client.db.insert(personOvertimeClasses).values({
      orgId: t.orgId,
      personId,
      overtimeClass,
      effectiveFrom: TEST_PERIOD.from,
      reason: 'Duties checked.',
      status: 'approved',
      decidedAt: at('2026-09-20', '12:00'),
      decidedBy: hr.userId,
      createdBy: admin.userId,
    });
  /** An approved request for a day, decided at an instant of the test's choosing. */
  const approved = (
    personId: string,
    workDate: string,
    kind: 'overtime' | 'off_day',
    decidedAt: Date,
    late = false,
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
      late,
    });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    await seedPeopleRequests(t.client.db, t.orgId);
    registerLeaveSeams();
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'WPK' });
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
    // A claim is made in the worker's name, so bala needs a login too.
    await addEmployeeLogin(t, {
      name: fx.names.bala,
      personId: fx.persons.bala,
      roleKey: 'employee',
    });
    hr = await t.actor('hradmin');
    admin = await t.actor('admin');

    await classed(fx.persons.asha, 'eligible');
    await classed(fx.persons.bala, 'exempt');
    const day = (key: 'asha' | 'bala', date: string, to: string) =>
      addWorkedDay(t.client.db, t.orgId, fx.persons[key], date, '09:00', to);
    for (const date of workingDays(TEST_PERIOD.from, TEST_PERIOD.to)) {
      await day('asha', date, date === PRIOR || date === AFTER ? '19:15' : '18:00');
      await day('bala', date, date === PRIOR ? '19:15' : '18:00');
    }
    await day('asha', SUNDAY_UNASKED, '15:30');
    await day('bala', SUNDAY_ASKED, '15:30');
    // Asha's first long day was approved the evening before; the second only the next morning.
    await approved(fx.persons.asha, PRIOR, 'overtime', at('2026-10-05', '18:00'));
    await approved(fx.persons.asha, AFTER, 'overtime', at('2026-10-09', '10:00'), true);
    await approved(fx.persons.bala, PRIOR, 'overtime', at('2026-10-05', '18:00'));
    await approved(fx.persons.bala, SUNDAY_ASKED, 'off_day', at('2026-10-02', '18:00'));
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    periodId = period!.id;
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        {
          personIds: [fx.persons.asha, fx.persons.bala],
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
    return t?.drop();
  });

  it('counts an approval only when it came before the work', async () => {
    const counting = await as(hr, (s) =>
      countingDutyRequests(s, [fx.persons.asha], TEST_PERIOD.from, TEST_PERIOD.to),
    );
    expect([...counting.keys()]).toEqual([`${fx.persons.asha}|${PRIOR}|overtime`]);
  });

  it('gives an exempt person comp off for approved off-day duty, and nothing without approval', async () => {
    const claims = await t.client.db
      .select({
        personId: attendanceHolidayClaims.personId,
        date: attendanceHolidayClaims.workDate,
        outcome: attendanceHolidayClaims.outcome,
      })
      .from(attendanceHolidayClaims)
      .where(eq(attendanceHolidayClaims.orgId, t.orgId));
    // Asha, eligible, worked a Sunday nobody had approved: no claim at all.
    expect(claims.filter((c) => c.personId === fx.persons.asha)).toEqual([]);
    expect(claims.filter((c) => c.personId === fx.persons.bala)).toEqual([
      { personId: fx.persons.bala, date: SUNDAY_ASKED, outcome: 'comp_off' },
    ]);
  });

  it('counts overtime only for the eligible, and only on days approved beforehand', async () => {
    await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
    const rows = await as(hr, (s) => listOvertime(s, { periodId }));
    const hers = rows.find((r) => r.personId === fx.persons.asha)!;
    expect(hers.countedMinutes).toBe(75);
    expect(hers.days.map((d) => [d.date, d.countedMinutes])).toEqual([
      [PRIOR, 75],
      [AFTER, 0],
    ]);
    // Exempt: nothing is recorded, approval or not.
    expect(rows.find((r) => r.personId === fx.persons.bala)).toBeUndefined();
  });

  it('shows the work nobody approved beforehand', async () => {
    const found = await as(hr, (s) =>
      unapprovedWork(s, { from: TEST_PERIOD.from, to: TEST_PERIOD.to }),
    );
    // Asha's Sunday, the long day approved only the next morning, and the holiday both worked.
    // Bala's longer working day earns an exempt person nothing either way, and bala's Sunday was
    // approved.
    expect(found.truncated).toBe(false);
    expect(
      found.items
        .filter((w) => w.personId === fx.persons.asha || w.personId === fx.persons.bala)
        .map((w) => [w.name, w.date, w.kind]),
    ).toEqual([
      [fx.names.asha, SUNDAY_UNASKED, 'off_day'],
      [fx.names.asha, AFTER, 'overtime'],
      [fx.names.asha, HOLIDAY, 'off_day'],
      [fx.names.bala, HOLIDAY, 'off_day'],
    ]);
  });

  it('hands pay no money for an exempt person, whatever was recorded for them', async () => {
    const [mine] = await t.client.db
      .select()
      .from(periodCloseOvertime)
      .where(eq(periodCloseOvertime.personId, fx.persons.asha));
    // A line left from before they were classed, approved.
    await t.client.db
      .insert(periodCloseOvertime)
      .values({ ...mine!, id: undefined, personId: fx.persons.bala, status: 'approved' });
    const preview = await as(hr, (s) => previewPayableDays(s, { periodId }, { now: NOW }));
    const his = preview.people.find((p) => p.personId === fx.persons.bala)!;
    expect(his.overtimeMinutes).toBe(0);
    expect(his.holidayWorkExtraPay).toEqual([]);
  });

  it('takes a request raised after the work to HR as well', async () => {
    const late = await as(asha, (s) =>
      requestDuty(
        s,
        {
          workDate: '2026-10-20',
          kind: 'overtime',
          plannedMinutes: 60,
          reason: 'Stayed for the grid test.',
        },
        { now: NOW },
      ),
    );
    expect(late.late).toBe(true);
    await approve(lead, late.id);
    const waiting = await t.client.db
      .select({ status: attendanceDutyRequests.status })
      .from(attendanceDutyRequests)
      .where(eq(attendanceDutyRequests.id, late.id));
    expect(waiting[0]!.status).toBe('pending');
    await approve(hr, late.id);
    const counting = await as(hr, (s) =>
      countingDutyRequests(s, [fx.persons.asha], '2026-10-20', '2026-10-20'),
    );
    expect(counting.get(`${fx.persons.asha}|2026-10-20|overtime`)?.id).toBe(late.id);
  });

  it('changes a class only from a period untouched for the person, with a second user', async () => {
    const proposal = {
      personId: fx.persons.asha,
      overtimeClass: 'exempt' as const,
      reason: 'Now supervises the site.',
    };
    await expect(
      as(hr, (s) => proposeOvertimeClass(s, { ...proposal, from: TEST_PERIOD.from })),
    ).rejects.toThrow('errors.people.classStart');
    const proposed = await as(hr, (s) => proposeOvertimeClass(s, proposal));
    await expect(approve(hr, proposed.id)).rejects.toThrow();
    await expect(
      as(hr, (s) =>
        s.tx
          .update(personOvertimeClasses)
          .set({ status: 'approved', decidedBy: s.actor.userId })
          .where(eq(personOvertimeClasses.id, proposed.id)),
      ),
    ).rejects.toThrow();
    await approve(admin, proposed.id);
    const on = async (date: string) =>
      (await as(hr, (s) => overtimeClassesOn(s.tx, t.orgId, [fx.persons.asha], date))).get(
        fx.persons.asha,
      )?.overtimeClass;
    expect(await on(TEST_PERIOD.from)).toBe('eligible');
    expect(await on('2026-11-26')).toBe('exempt');
  });

  it('shows the approver the change, and keeps a proposal sent back open to approval', async () => {
    const proposed = await as(hr, (s) =>
      proposeOvertimeClass(s, {
        personId: fx.persons.bala,
        overtimeClass: 'eligible',
        reason: 'Back on the tools.',
      }),
    );
    expect(await as(admin, (s) => overtimeClassFacts(s, proposed.id))).toMatchObject({
      from: 'exempt',
      to: 'eligible',
      reason: 'Back on the tools.',
    });
    const request = await approvalOf(proposed.id);
    await as(admin, (s) =>
      sendBackRequest(s, request!, { comment: 'Say which site.' }, { now: NOW }),
    );
    await as(hr, (s) => resubmitRequest(s, request!, {}, { now: NOW }));
    await approve(admin, proposed.id);
    const [row] = await t.client.db
      .select()
      .from(personOvertimeClasses)
      .where(eq(personOvertimeClasses.id, proposed.id));
    expect(row!.status).toBe('approved');
    // Decided, it still shows what there was before it.
    expect(await as(admin, (s) => overtimeClassFacts(s, proposed.id))).toMatchObject({
      from: 'exempt',
      to: 'eligible',
    });
  });

  it('gives no default class until the company chooses one, then only from that day', async () => {
    const on = (date: string) => as(hr, (s) => overtimeDefaultOn(s.tx, t.orgId, date));
    expect(await on('2026-10-28')).toBeNull();
    const proposed = await as(hr, (s) => proposeOvertimeDefault(s, { value: 'exempt' }));
    // Proposed some weeks ago and only approved now: it applies from the approval, not back to then.
    await t.client.db
      .update(companyChangeRequests)
      .set({ effectiveOn: '2026-09-01' })
      .where(
        and(
          eq(companyChangeRequests.subject, 'setting'),
          eq(companyChangeRequests.status, 'pending'),
        ),
      );
    await as(admin, (s) =>
      approveRequest(s, proposed.approvalRequestId, { comment: null }, { now: NOW }),
    );
    expect(await on('2099-01-01')).toBe('exempt');
    expect(await on('2020-01-01')).toBeNull();
    expect(await on('2026-09-15')).toBeNull();
  });
});
