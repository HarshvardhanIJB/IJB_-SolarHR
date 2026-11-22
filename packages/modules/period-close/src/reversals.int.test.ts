import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { approvalRequests, leaveLossOfPay } from '@solarhr/db';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { recomputeForPeople, setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import {
  lossOfPay,
  registerLeaveSeams,
  reverseLossOfPay,
  setLeaveClockOverride,
} from '@solarhr/module-leave';
import {
  convertRemainingAbsences,
  lineOverview,
  payableDays,
  periodsFor,
  preCloseChecks,
  prepareClose,
  previewPayableDays,
  requestReopen,
  setPeriodCloseClockOverride,
  signOff,
} from './index';
import {
  addWorkedDay,
  createTeamFixture,
  grantRole,
  seedPeriodCloseForTest,
  TEST_PERIOD,
  workingDays,
  type TeamFixture,
} from './testing';

/*
 * Loss of pay corrected after a period's last day but before it closes belongs to that period: the
 * snapshot nets it, records which corrections it netted, and no later period counts them again, across
 * a reopen and a second close. A correction made after the close still arrives once, as an earlier
 * reversal in the period it was made in. Fixed dates, pinned clocks (28 October 2026, 10:00 in India).
 */

const gate = await databaseTestGate();
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const TODAY = '2026-10-28';
const NOW = ist(TODAY, '10:00');
const DEV_DAY = '2026-10-15'; // absent, converted to loss of pay, reversed after the period's last day
const BALA_DAY = '2026-10-20'; // unpaid leave approved in advance and cancelled before the period began
const ASHA_DAY = '2026-10-14'; // absent, converted, kept until after the close

describe.skipIf(!gate.available)('loss of pay corrected around the close (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let admin: Actor;
  let periodId: string;
  let nextId: string;
  let previousId: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const db = () => t.client.db;
  const approve = async (actor: Actor, entityId: string) => {
    const [row] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entityId));
    return as(actor, (s) => approveRequest(s, row!.id, { comment: null }, { now: NOW }));
  };
  const figures = async (id: string, name: 'dev' | 'asha' | 'bala') =>
    (
      await as(hr, (s) =>
        previewPayableDays(s, { periodId: id, personIds: [fx.persons[name]] }, { now: NOW }),
      )
    ).people[0]!;
  const lopOf = async (name: 'dev' | 'asha' | 'bala', version?: number) =>
    (
      await as(hr, (s) =>
        payableDays(s, {
          periodId,
          personIds: [fx.persons[name]],
          ...(version ? { version } : {}),
        }),
      )
    ).people[0]!;
  const nextOf = async (name: 'dev' | 'asha') =>
    (
      await as(hr, (s) =>
        previewPayableDays(s, { periodId: nextId, personIds: [fx.persons[name]] }, { now: NOW }),
      )
    ).people[0]!;
  /** HR confirms every group from the bottom up, on the managers' behalf. */
  const confirmAll = async () => {
    for (let i = 0; i < 6; i += 1) {
      const view = await as(hr, (s) => lineOverview(s, { periodId }, { now: NOW }));
      const open = view.groups.filter(
        (g) => g.state !== 'confirmed' && g.state !== 'empty' && g.total > 0,
      );
      if (open.length === 0) return;
      const group = open.find((g) => g.blockedBy.length === 0) ?? open[0]!;
      await as(hr, (s) =>
        signOff(
          s,
          {
            periodId,
            groupKey: group.key,
            ...(group.key === 'hr' ? {} : { reason: 'Confirmed for the manager in the test.' }),
          },
          { now: NOW },
        ),
      );
    }
  };
  const close = async () => {
    const request = await as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }));
    await approve(admin, request.id);
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    registerLeaveSeams();
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(() => NOW);
    fx = await createTeamFixture(db(), t.orgId, { prefix: 'WPV' });
    hr = await t.actor('hradmin');
    admin = await t.actor('admin');
    await grantRole(t, 'payroll', 'payroll');
    const days = workingDays(TEST_PERIOD.from, TEST_PERIOD.to, ['2026-10-02']);
    for (const key of ['director', 'head', 'lead', 'asha', 'bala', 'dev', 'chetan'] as const) {
      for (const date of days) {
        if (key === 'chetan' && date < '2026-10-12') continue;
        if (key === 'dev' && date === DEV_DAY) continue;
        if (key === 'asha' && date === ASHA_DAY) continue;
        await addWorkedDay(db(), t.orgId, fx.persons[key], date);
      }
    }
    const periods = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TODAY }),
    );
    periodId = periods.find((p) => p.fromDate === TEST_PERIOD.from)!.id;
    nextId = periods.find((p) => p.fromDate === '2026-10-26')!.id;
    previousId = (
      await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: '2026-09-10', to: '2026-09-10' }),
      )
    )[0]!.id;
    // Unpaid leave approved in advance for 20 October and cancelled on 20 September: leave wrote the entry
    // dated the leave day and the correction dated the day of the cancellation, before this period began.
    const [entry] = await db()
      .insert(leaveLossOfPay)
      .values({
        orgId: t.orgId,
        personId: fx.persons.bala,
        kind: 'entry',
        source: 'unpaid_leave',
        workDate: BALA_DAY,
        milliDays: 1000,
        effectiveOn: BALA_DAY,
      })
      .returning({ id: leaveLossOfPay.id });
    await db().insert(leaveLossOfPay).values({
      orgId: t.orgId,
      personId: fx.persons.bala,
      kind: 'reversal',
      source: 'unpaid_leave',
      workDate: BALA_DAY,
      milliDays: 1000,
      effectiveOn: '2026-09-20',
      reversesId: entry!.id,
    });
  }, 300_000);
  afterAll(() => {
    for (const set of [setClockOverride, setLeaveClockOverride, setPeriodCloseClockOverride])
      set(null);
    return t?.drop();
  });

  it('nets a correction dated before the period began (unpaid leave approved in advance, then cancelled)', async () => {
    // October: the day was never lost pay. Neighbouring periods list nothing for it.
    expect(await figures(periodId, 'bala')).toMatchObject({
      lopDays: '0',
      paidDays: '30',
      earlierReversals: [],
    });
    expect(await figures(previousId, 'bala')).toMatchObject({
      lopDays: '0',
      earlierReversals: [],
      lateLop: [],
    });
    expect(await figures(nextId, 'bala')).toMatchObject({
      lopDays: '0',
      earlierReversals: [],
      lateLop: [],
    });
  });

  it('nets a correction made after the last day and before the close, and blocks the close until the day is explained', async () => {
    const converted = await as(hr, (s) =>
      convertRemainingAbsences(s, { periodId, reason: 'Absent without leave.' }, { now: NOW }),
    );
    expect(converted.converted).toBe(2);
    expect(
      (await as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }))).checks.find(
        (c) => c.key === 'absences_unresolved',
      )!.count,
    ).toBe(0);
    // The period ended on 25 October; the correction is made on 28 October (today).
    const entry = (
      await as(hr, (s) => lossOfPay(s, { from: DEV_DAY, to: DEV_DAY, personIds: [fx.persons.dev] }))
    ).days[0]!;
    const reversal = await as(hr, (s) =>
      reverseLossOfPay(
        s,
        { entryId: entry.id, reason: 'Was on approved site work.' },
        { now: NOW },
      ),
    );
    expect(reversal.effectiveOn).toBe(TODAY);
    // The absence is unexplained again: the close is blocked until it is resolved.
    const checks = await as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }));
    expect(checks.checks.find((c) => c.key === 'absences_unresolved')!.items).toEqual([
      expect.objectContaining({ personName: fx.names.dev, date: DEV_DAY }),
    ]);
    // Even before it is explained the live figures already count the correction in this period.
    const live = await as(hr, (s) =>
      previewPayableDays(s, { periodId, personIds: [fx.persons.dev] }, { now: NOW }),
    );
    expect(live.people[0]).toMatchObject({ lopDays: '0', paidDays: '30' });
    // It is resolved the way an unexplained absence is: the day is regularised.
    await addWorkedDay(db(), t.orgId, fx.persons.dev, DEV_DAY);
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [fx.persons.dev], from: DEV_DAY, to: DEV_DAY },
        { now: NOW },
      ),
    );
    expect(
      (await as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }))).checks.find(
        (c) => c.key === 'absences_unresolved',
      )!.count,
    ).toBe(0);
    await confirmAll();
    await close();
    // January's example: this period's loss of pay for that day is zero, and the next period has no earlier reversal for it.
    const dev = await lopOf('dev');
    expect(dev).toMatchObject({
      lopDays: '0',
      paidDays: '30',
      earlierReversals: [],
    });
    expect((await nextOf('dev')).earlierReversals).toEqual([]);
    // Asha's day stays loss of pay.
    expect((await lopOf('asha')).lopDays).toBe('1');
    // Bala's cancelled leave is zero in the closed period and in no other.
    expect((await lopOf('bala')).lopDays).toBe('0');
    expect((await figures(previousId, 'bala')).earlierReversals).toEqual([]);
    expect((await figures(nextId, 'bala')).earlierReversals).toEqual([]);
  });

  it('lists a correction made after the close once, as an earlier reversal in the period it was made in', async () => {
    const entry = (
      await as(hr, (s) =>
        lossOfPay(s, { from: ASHA_DAY, to: ASHA_DAY, personIds: [fx.persons.asha] }),
      )
    ).days[0]!;
    await as(hr, (s) =>
      reverseLossOfPay(
        s,
        { entryId: entry.id, reason: 'The audit found a missed punch.' },
        { now: NOW },
      ),
    );
    expect((await lopOf('asha')).lopDays).toBe('1'); // the closed period is untouched
    const next = await nextOf('asha');
    expect(next.earlierReversals).toEqual([
      expect.objectContaining({ periodFrom: '2026-09-26', days: '1', originalWorkDate: ASHA_DAY }),
    ]);
    // Asking again does not add it twice.
    expect((await nextOf('asha')).earlierReversals).toHaveLength(1);
  });

  it('nets it in the second close after a reopen and the next period stops listing it', async () => {
    const request = await as(hr, (s) =>
      requestReopen(
        s,
        { periodId, reason: 'A missed punch was found for one person.' },
        { now: NOW },
      ),
    );
    await approve(admin, request.id);
    // While the period is open again its old version is not current: the next period still lists it, once.
    expect((await nextOf('asha')).earlierReversals).toHaveLength(1);
    // The day is explained (a regularised day), so only that person needs confirming again.
    await addWorkedDay(db(), t.orgId, fx.persons.asha, ASHA_DAY);
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [fx.persons.asha], from: ASHA_DAY, to: ASHA_DAY },
        { now: NOW },
      ),
    );
    const view = await as(hr, (s) => lineOverview(s, { periodId }, { now: NOW }));
    expect(view.totals).toMatchObject({ stale: 1 });
    await confirmAll();
    await close();
    const v1 = await lopOf('asha', 1);
    const v2 = await lopOf('asha', 2);
    expect(v1.lopDays).toBe('1');
    expect(v2).toMatchObject({ lopDays: '0', paidDays: '30' });
    // The second version netted the correction: the next period does not list it again.
    expect((await nextOf('asha')).earlierReversals).toEqual([]);
    const periods = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    expect(periods[0]!.currentVersion).toBe(2);
  });
});
