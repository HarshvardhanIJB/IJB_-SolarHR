import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from '@solarhr/db/orm';
import { attendanceDailyRecords, periodClosePeriods, positionVersions } from '@solarhr/db';
import { withScope, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import {
  chooseDefaultPeriod,
  computePeriodOvertime,
  listOvertime,
  overtimeStatus,
  periodsFor,
  recentPeriods,
  setPeriodCloseClockOverride,
} from './index';
import {
  addEmployeeLogin,
  createTeamFixture,
  seedPeriodCloseForTest,
  TEST_PERIOD,
  type TeamFixture,
} from './testing';

/*
 * What the overtime screen needs to say why: whether overtime was worked out (a run that finds nothing
 * leaves no rows, so a record of the run is the only way to tell "none" from "not yet"), how many people
 * had working days without a shift, and which legal entity's period a viewer opens on when two entities
 * have a period ending the same day. Fixed dates, pinned clocks (28 October 2026, 10:00 in India).
 */

const gate = await databaseTestGate();
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const NOW = ist('2026-10-28', '10:00');

describe.skipIf(!gate.available)('the overtime screen says why (database)', () => {
  let t: SeededTestDatabase;
  let one: TeamFixture;
  let two: TeamFixture;
  let hr: Actor;
  let employee: Actor;
  let head: Actor;
  let periodOne: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    registerLeaveSeams();
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(() => NOW);
    // Two companies with a period ending the same day. The second to sort by id is the one the viewer works in.
    const a = await createTeamFixture(t.client.db, t.orgId, { prefix: 'WPO1' });
    const b = await createTeamFixture(t.client.db, t.orgId, { prefix: 'WPO2' });
    [one, two] = [a, b].sort((x, y) => x.entityId.localeCompare(y.entityId)) as [
      TeamFixture,
      TeamFixture,
    ];
    hr = await t.actor('hradmin');
    employee = await addEmployeeLogin(t, {
      name: one.names.asha,
      personId: one.persons.asha,
      roleKey: 'employee',
    });
    head = await addEmployeeLogin(t, {
      name: one.names.head,
      personId: one.persons.head,
      roleKey: 'hiring_manager',
    });
    periodOne = (
      await as(hr, (s) =>
        periodsFor(s, {
          legalEntityId: one.entityId,
          from: TEST_PERIOD.from,
          to: TEST_PERIOD.from,
        }),
      )
    )[0]!.id;
  }, 300_000);
  afterAll(() => {
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(null);
    return t?.drop();
  });

  describe('worked out, or not yet', () => {
    it('says it has not been worked out, for people who may work it out and for those who may not', async () => {
      const mine = await as(hr, (s) => overtimeStatus(s, { periodId: periodOne }));
      expect(mine).toMatchObject({ computed: false, ranAt: null, canCompute: true });
      const theirs = await as(employee, (s) => overtimeStatus(s, { periodId: periodOne }));
      expect(theirs).toMatchObject({ computed: false, canCompute: false, noShiftPeople: null });
      expect(await as(hr, (s) => listOvertime(s, { periodId: periodOne }))).toEqual([]);
    });

    it('records that it was worked out even when it came to nothing, with who and when', async () => {
      const summary = await as(hr, (s) =>
        computePeriodOvertime(s, { periodId: periodOne }, { now: NOW }),
      );
      expect(summary.people).toBeGreaterThan(0);
      expect(summary.created).toBe(0);
      // No rows: the only thing that tells "none" from "not yet" is the record of the run.
      expect(await as(hr, (s) => listOvertime(s, { periodId: periodOne }))).toEqual([]);
      const status = await as(hr, (s) => overtimeStatus(s, { periodId: periodOne }));
      expect(status).toMatchObject({ computed: true, ranOn: '2026-10-28', noShiftPeople: 0 });
      expect(status.ranAt).toBe(NOW.toISOString());
      // Everyone who may read overtime sees that it was worked out.
      const theirs = await as(employee, (s) => overtimeStatus(s, { periodId: periodOne }));
      expect(theirs).toMatchObject({ computed: true, ranOn: '2026-10-28', noShiftPeople: null });
      // Another period of the same entity is still "not yet".
      const next = (
        await as(hr, (s) =>
          periodsFor(s, { legalEntityId: one.entityId, from: '2026-10-26', to: '2026-10-26' }),
        )
      )[0]!;
      expect((await as(hr, (s) => overtimeStatus(s, { periodId: next.id }))).computed).toBe(false);
    });
  });

  describe('working days without a shift', () => {
    it('counts the people who have them, and says so only to people who may work overtime out', async () => {
      // Three working days of one person with no shift (the day engine's `no_roster`): the days exist
      // from the first run, so they are changed in place.
      const days = ['2026-10-01', '2026-10-03', '2026-10-05'];
      await t.client.db
        .update(attendanceDailyRecords)
        .set({ dayType: 'working', expectedMinutes: 0, flags: ['no_roster'] })
        .where(
          and(
            eq(attendanceDailyRecords.personId, one.persons.asha),
            inArray(attendanceDailyRecords.workDate, days),
          ),
        );
      const later = new Date(NOW.getTime() + 60_000);
      const summary = await as(hr, (s) =>
        computePeriodOvertime(s, { periodId: periodOne }, { now: later }),
      );
      expect(summary.noShiftPeople).toBe(1);
      // The latest run is what the screen reads.
      const status = await as(hr, (s) => overtimeStatus(s, { periodId: periodOne }));
      expect(status.noShiftPeople).toBe(1);
      expect(
        (await as(employee, (s) => overtimeStatus(s, { periodId: periodOne }))).noShiftPeople,
      ).toBeNull();
      // A weekly off with no shift is not a working day: it does not count.
      await t.client.db
        .update(attendanceDailyRecords)
        .set({ dayType: 'weekly_off' })
        .where(
          and(
            eq(attendanceDailyRecords.personId, one.persons.asha),
            inArray(attendanceDailyRecords.workDate, days),
          ),
        );
      const again = await as(hr, (s) =>
        computePeriodOvertime(
          s,
          { periodId: periodOne },
          { now: new Date(NOW.getTime() + 120_000) },
        ),
      );
      expect(again.noShiftPeople).toBe(0);
    });
  });

  describe('the period a viewer opens on', () => {
    it('is the one of the company their people work in, not the one whose id sorts first', async () => {
      // The head of the first company has most of their line in the second: the line below the lead moves over.
      for (const key of ['lead', 'asha', 'bala', 'chetan'] as const) {
        await t.client.db
          .update(positionVersions)
          .set({ legalEntityId: two.entityId })
          .where(eq(positionVersions.positionId, one.seats[key]));
      }
      const listed = await as(head, (s) => recentPeriods(s, { monthsBack: 2 }, { now: NOW }));
      expect(listed.preferredEntityIds[0]).toBe(two.entityId);
      const sameDates = listed.periods.filter((p) => p.from === TEST_PERIOD.from);
      expect(sameDates.map((p) => p.legalEntityId).sort()).toEqual(
        [one.entityId, two.entityId].sort(),
      );
      // The id order would pick the first company; the viewer's people are in the second.
      expect(one.entityId.localeCompare(two.entityId)).toBeLessThan(0);
      expect(chooseDefaultPeriod(listed.periods, listed.preferredEntityIds)!.legalEntityId).toBe(
        two.entityId,
      );
      expect(listed.periods[0]!.legalEntityName).toBeTruthy();
    });

    it('opens HR on the first company by code, whatever the ids', async () => {
      const listed = await as(hr, (s) => recentPeriods(s, { monthsBack: 2 }, { now: NOW }));
      const codes = ['WPO1', 'WPO2'];
      const mineFirst = listed.preferredEntityIds.filter((id) =>
        [one.entityId, two.entityId].includes(id),
      );
      const byCode = [one, two].sort((x, y) => codes.indexOf(x.prefix) - codes.indexOf(y.prefix));
      expect(mineFirst).toEqual(byCode.map((f) => f.entityId));
    });

    it('opens on the closed period, not on an older one that nobody ever started', async () => {
      const setStatus = (status: 'open' | 'closed') =>
        t.client.db
          .update(periodClosePeriods)
          .set({ status })
          .where(eq(periodClosePeriods.id, periodOne));
      await setStatus('closed');
      try {
        // Reading the periods creates the earlier months, all still open and empty.
        const listed = await as(head, (s) => recentPeriods(s, { monthsBack: 6 }, { now: NOW }));
        // One company only: another one's period of the same dates would rightly still be waiting.
        const own = listed.periods.filter((p) => p.legalEntityId === one.entityId);
        expect(own.some((p) => p.ended && p.status === 'open')).toBe(true);
        expect(chooseDefaultPeriod(own, [one.entityId])!.id).toBe(periodOne);
      } finally {
        await setStatus('open');
      }
    });
  });
});
