import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceHolidayClaims,
  companyChangeRequests,
  periodCloseOvertime,
  personOvertimeClasses,
} from '@solarhr/db';
import { approveRequest, proposeOvertimeDefault, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { recomputeForPeople, requestDuty, setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { getOvertimeClass, overtimeClassesOn } from '@solarhr/module-people';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import {
  computePeriodOvertime,
  periodsFor,
  setPeriodCloseClockOverride,
  trustedSession,
} from './index';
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
 * People with no overtime class, in a company that has chosen no default: nothing about their extra
 * work changes. asha runs over on one day and works a Sunday, and asks nobody beforehand. The tests
 * run in order; the last chooses a default and shows that someone already joined is untouched.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const NOW = at('2026-10-28', '10:00');
const LONG = '2026-10-20';
const SUNDAY = '2026-10-18';

describe.skipIf(!gate.available)('people with no overtime class (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let admin: Actor;
  let lead: Actor;
  let asha: Actor;
  let periodId: string;

  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const approve = async (actor: Actor, entityId: string) => {
    const [request] = await t.client.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entityId))
      .orderBy(desc(approvalRequests.createdAt));
    return as(actor, (s) => approveRequest(s, request!.id, { comment: null }, { now: NOW }));
  };
  const claim = async () =>
    (
      await t.client.db
        .select()
        .from(attendanceHolidayClaims)
        .where(
          and(
            eq(attendanceHolidayClaims.personId, fx.persons.asha),
            eq(attendanceHolidayClaims.workDate, SUNDAY),
          ),
        )
    )[0]!;
  const snapshot = async () => {
    const built = await as(hr, async (s) => {
      const trusted = trustedSession(s);
      return buildSnapshotFigures(
        trusted,
        await loadPeriodState(trusted, await periodRow(s, periodId), NOW),
      );
    });
    return built.find((b) => b.personId === fx.persons.asha)!;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    await seedPeopleRequests(t.client.db, t.orgId);
    registerLeaveSeams();
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'WPN' });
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
    hr = await t.actor('hradmin');
    admin = await t.actor('admin');
    for (const date of workingDays(TEST_PERIOD.from, TEST_PERIOD.to))
      await addWorkedDay(
        t.client.db,
        t.orgId,
        fx.persons.asha,
        date,
        '09:00',
        date === LONG ? '19:15' : '18:00',
      );
    await addWorkedDay(t.client.db, t.orgId, fx.persons.asha, SUNDAY, '09:00', '15:30');
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    periodId = period!.id;
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [fx.persons.asha], from: TEST_PERIOD.from, to: TEST_PERIOD.to },
        { now: NOW },
      ),
    );
  }, 300_000);
  afterAll(() => {
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(null);
    return t?.drop();
  });

  it('earns as before with no approval asked: the claim, the overtime and the close', async () => {
    expect(await t.client.db.select().from(personOvertimeClasses)).toEqual([]);
    expect(
      (await as(hr, (s) => overtimeClassesOn(s.tx, t.orgId, [fx.persons.asha], LONG))).size,
    ).toBe(0);
    expect((await claim()).status).toBe('pending');
    await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
    const [row] = await t.client.db
      .select()
      .from(periodCloseOvertime)
      .where(eq(periodCloseOvertime.personId, fx.persons.asha));
    expect(row!.countedMinutes).toBe(75);
    await approve(lead, row!.id);
    await approve(lead, (await claim()).id);
    const built = await snapshot();
    expect(built.overtimeClass).toBeNull();
    expect(built.overtimeMinutes).toBe(75);
    const paid = (await claim()).outcome !== 'comp_off';
    expect(built.holidayWork.length).toBe(paid ? 1 : 0);
  });

  it('takes no request for extra work from someone with no class, and says to ask HR', async () => {
    await expect(
      as(asha, (s) =>
        requestDuty(
          s,
          { workDate: SUNDAY, kind: 'off_day', plannedMinutes: 60, reason: 'Panel check.' },
          { now: NOW },
        ),
      ),
    ).rejects.toThrow('errors.attendance.dutyNoClass');
  });

  it('shows a person’s class only to them and to those who read whole records', async () => {
    const own = await as(asha, (s) => getOvertimeClass(s, fx.persons.asha));
    expect(own).toMatchObject({ current: null, canPropose: false });
    await expect(as(asha, (s) => getOvertimeClass(s, fx.persons.bala))).rejects.toThrow();
    // A manager holds the reduced record only.
    await expect(as(lead, (s) => getOvertimeClass(s, fx.persons.asha))).rejects.toThrow();
    expect(await as(hr, (s) => getOvertimeClass(s, fx.persons.asha))).toMatchObject({
      canPropose: true,
    });
  });

  it('leaves someone who joined before the default was approved exactly as they were', async () => {
    const before = await snapshot();
    const proposed = await as(hr, (s) => proposeOvertimeDefault(s, { value: 'exempt' }));
    // Proposed before asha's work, approved after it.
    await t.client.db
      .update(companyChangeRequests)
      .set({ effectiveOn: '2019-01-01' })
      .where(
        and(
          eq(companyChangeRequests.subject, 'setting'),
          eq(companyChangeRequests.status, 'pending'),
        ),
      );
    await as(admin, (s) =>
      approveRequest(s, proposed.approvalRequestId, { comment: null }, { now: NOW }),
    );
    const after = await snapshot();
    expect(after.overtimeClass).toBeNull();
    expect(after.overtimeMinutes).toBe(before.overtimeMinutes);
    expect(after.holidayWork).toEqual(before.holidayWork);
  });
});
