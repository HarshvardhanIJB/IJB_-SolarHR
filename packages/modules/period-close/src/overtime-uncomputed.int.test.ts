import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attendanceDutyRequests, personOvertimeClasses } from '@solarhr/db';
import { withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { recomputeForPeople, setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import {
  computePeriodOvertime,
  periodsFor,
  preCloseChecks,
  setPeriodCloseClockOverride,
} from './index';
import {
  addWorkedDay,
  createTeamFixture,
  seedPeriodCloseForTest,
  TEST_PERIOD,
  type TeamFixture,
} from './testing';

/*
 * A month does not close while an approved day with time over is in nobody's overtime figures. It is
 * not held for a rejected request, for someone whose class is not paid overtime, or for a day with no
 * time over. asha is eligible, bala exempt. Invented people; the tests run in order.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const NOW = at('2026-10-28', '10:00');

describe.skipIf(!gate.available)('approved days not worked out (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let periodId: string;

  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const held = async () =>
    (await as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }))).checks
      .find((c) => c.key === 'overtime_uncomputed')
      ?.items.map((i) => ({ personId: i.personId, date: i.date }));
  const compute = () => as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
  const decided = (who: 'asha' | 'bala', workDate: string, status: 'approved' | 'rejected') =>
    t.client.db.insert(attendanceDutyRequests).values({
      orgId: t.orgId,
      personId: fx.persons[who],
      workDate,
      kind: 'overtime',
      plannedMinutes: 120,
      reason: 'Grid connection.',
      status,
      consentAt: at('2026-10-01', '09:00'),
      decidedAt: at('2026-10-01', '12:00'),
    });
  const worked = async (who: 'asha' | 'bala', date: string, out: string) => {
    await addWorkedDay(t.client.db, t.orgId, fx.persons[who], date, '09:00', out);
    await as(hr, (s) =>
      recomputeForPeople(s, { personIds: [fx.persons[who]], from: date, to: date }, { now: NOW }),
    );
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    registerLeaveSeams();
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'OTU' });
    hr = await t.actor('hradmin');
    const admin = await t.actor('admin');
    await t.client.db.insert(personOvertimeClasses).values(
      (
        [
          ['asha', 'eligible'],
          ['bala', 'exempt'],
        ] as const
      ).map(([who, overtimeClass]) => ({
        orgId: t.orgId,
        personId: fx.persons[who],
        overtimeClass,
        effectiveFrom: '2026-01-01',
        reason: 'Duties checked.',
        status: 'approved' as const,
        decidedAt: at('2026-09-20', '12:00'),
        decidedBy: hr.userId,
        createdBy: admin.userId,
      })),
    );
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    periodId = period!.id;
  }, 300_000);
  afterAll(() => {
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(null);
    return t?.drop();
  });

  it('does not wait for a rejected request, an exempt person or a day with no time over', async () => {
    await decided('asha', '2026-10-08', 'rejected');
    await worked('asha', '2026-10-08', '20:00');
    await decided('asha', '2026-10-09', 'approved');
    await worked('asha', '2026-10-09', '18:00');
    await decided('bala', '2026-10-06', 'approved');
    await worked('bala', '2026-10-06', '20:00');
    expect(await held()).toBeUndefined();
  });

  it('waits for an approved day worked, until overtime is worked out, and again for a later one', async () => {
    await decided('asha', '2026-10-06', 'approved');
    await worked('asha', '2026-10-06', '20:00');
    expect(await held()).toEqual([{ personId: fx.persons.asha, date: '2026-10-06' }]);
    await compute();
    expect(await held()).toBeUndefined();
    await decided('asha', '2026-10-07', 'approved');
    await worked('asha', '2026-10-07', '20:00');
    expect(await held()).toEqual([{ personId: fx.persons.asha, date: '2026-10-07' }]);
    await compute();
    expect(await held()).toBeUndefined();
  });
});
