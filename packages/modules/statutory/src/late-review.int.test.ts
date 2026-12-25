import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceLateDecisions,
  attendancePunches,
  employments,
} from '@solarhr/db';
import {
  approveRequest,
  ConflictError,
  rejectRequest,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  confirmLateDeduction,
  lateLedgerInUse,
  lateReview,
  openLateDeductions,
  recomputeForPeople,
  registerCycleProvider,
  registerLateLedger,
  reverseLateDeduction,
  setClockOverride,
  settleLateLossOfPay,
} from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, runAccrual, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  createTeamFixture,
  seedPeriodCloseForTest,
  type TeamFixture,
  type TeamKey,
} from '@solarhr/module-period-close/testing';
import { ruleRepository } from '@solarhr/module-rules';
import { registerAttendanceBridge } from './index';
import { seedStatutory } from './seed';

/*
 * Late-arrival deductions over an attendance cycle (26th to 25th): a day is charged once however the
 * groups shift, a split deduction is one unit, someone who left or joined inside a cycle is still
 * looked at, and a decision stays visible when its rule is switched off. Two arrivals a cycle are
 * free and every two after them cost a day. The clocks are pinned to 28 October 2026.
 */

const gate = await databaseTestGate();
const ist = (date: string, time: string) => new Date(zonedMs(date, time, 'Asia/Kolkata'));
const NOW = ist('2026-10-28', '10:00');
const TODAY = '2026-10-28';
const pin = (fn: (() => Date) | null) => {
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
};

describe.skipIf(!gate.available)('late-arrival decisions (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let admin: Actor;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const request = async (entityId: string) =>
    (await db().select().from(approvalRequests).where(eq(approvalRequests.entityId, entityId)))[0]!
      .id;
  const approve = async (entityId: string) => {
    const id = await request(entityId);
    await as(admin, (s) => approveRequest(s, id, { comment: null }, { now: NOW }));
  };
  const reject = async (entityId: string) => {
    const id = await request(entityId);
    await as(admin, (s) => rejectRequest(s, id, { comment: 'Not agreed.' }, { now: NOW }));
  };
  const lateOn = async (key: TeamKey, ...dates: string[]) => {
    for (const date of dates)
      await db()
        .insert(attendancePunches)
        .values(
          (
            [
              ['in', '10:30'],
              ['out', '18:30'],
            ] as const
          ).map(([direction, time]) => ({
            orgId: t.orgId,
            personId: fx.persons[key],
            punchedAt: ist(date, time),
            direction,
            kind: 'office',
            source: 'system',
            idempotencyKey: `late:${key}:${date}:${direction}`,
          })),
        );
    const sorted = [...dates].sort();
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [fx.persons[key]], from: sorted[0]!, to: sorted.at(-1)! },
        { now: NOW },
      ),
    );
  };
  const review = async (key: TeamKey, month: string) =>
    (await as(hr, (s) => lateReview(s, { month, personId: fx.persons[key] }, { now: NOW })))
      .people[0];
  const confirm = (key: TeamKey, month: string, ordinal: number) =>
    as(hr, (s) =>
      confirmLateDeduction(s, { personId: fx.persons[key], month, ordinal }, { now: NOW }),
    );
  const rows = (key: TeamKey) =>
    db()
      .select()
      .from(attendanceLateDecisions)
      .where(
        and(
          eq(attendanceLateDecisions.orgId, t.orgId),
          eq(attendanceLateDecisions.personId, fx.persons[key]),
        ),
      );
  const openFor = (key: TeamKey, from: string, to: string) =>
    as(systemActor(t.orgId), (s) =>
      openLateDeductions(s, { from, to, personIds: [fx.persons[key]] }, { now: NOW }),
    );
  /** Ends the late rule in force and adds a changed one from a date, as the rules studio would. */
  const changeRule = (from: string, values: Record<string, [string, string]>) =>
    as(systemActor(t.orgId), async (s) => {
      const repo = ruleRepository(s);
      const current = (await repo.listVersions({ statuses: ['approved'] }))
        .filter((v) => v.packKey === 'attendance_late_policy')
        .at(-1)!;
      const before = new Date(`${from}T00:00:00Z`);
      before.setUTCDate(before.getUTCDate() - 1);
      await repo.saveVersion({ ...current, effectiveTo: before.toISOString().slice(0, 10) });
      const changed = Object.fromEntries(
        Object.entries(values).map(([field, [result, value]]) => [
          field,
          {
            kind: 'lookup',
            dimensions: ['grade', 'location'],
            result,
            rows: [],
            default: value,
          },
        ]),
      );
      await repo.saveVersion({
        ...current,
        id: `attendance_late_policy:test:${from.replaceAll('-', '')}`,
        effectiveFrom: from,
        values: { ...current.values, ...changed },
      } as typeof current);
    });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    await seedStatutory(t.client.db, t.orgId);
    registerLeaveSeams();
    registerAttendanceBridge();
    pin(() => NOW);
    fx = await createTeamFixture(db(), t.orgId, { prefix: 'LAT' });
    hr = await t.actor('hradmin');
    admin = await t.actor('admin');
    await as(hr, (s) => runAccrual(s, { from: '2026-01-01', to: TODAY }, { now: NOW }));
    await changeRule('2026-04-15', {
      late_month: ['text', 'cycle'],
      late_deduction_days: ['count', '1'],
    });
  }, 600_000);
  afterAll(async () => {
    pin(null);
    registerAttendanceBridge();
    await t?.drop();
  });

  it('never charges an arrival twice when an earlier late day shifts the groups', async () => {
    // The first two are free; the third and fourth make the first deduction.
    await lateOn('lead', '2026-05-05', '2026-05-06', '2026-05-07', '2026-05-08');
    await confirm('lead', '2026-05', 1);
    await approve((await rows('lead'))[0]!.leaveAdjustmentId!);

    await lateOn('lead', '2026-05-04');
    let person = (await review('lead', '2026-05'))!;
    expect(person.deductions.map((d) => [d.status, d.arrivalDates])).toEqual([
      ['confirmed', ['2026-05-07', '2026-05-08']],
    ]);

    await lateOn('lead', '2026-05-11');
    person = (await review('lead', '2026-05'))!;
    expect(person.deductions.map((d) => [d.ordinal, d.status, d.arrivalDates])).toEqual([
      [1, 'confirmed', ['2026-05-07', '2026-05-08']],
      [2, 'proposed', ['2026-05-06', '2026-05-11']],
    ]);

    await confirm('lead', '2026-05', 2);
    person = (await review('lead', '2026-05'))!;
    expect(person.deductions.map((d) => [d.status, d.needsReview])).toEqual([
      ['confirmed', []],
      ['confirmed', []],
    ]);
    const charged = person.deductions.flatMap((d) => d.arrivalDates);
    expect(new Set(charged).size).toBe(charged.length);
    // Each deduction is marked on the arrival that made it due.
    expect(person.arrivals.map((a) => a.deduction)).toEqual([null, null, null, null, 1, 2]);
    await expect(confirm('lead', '2026-05', 3)).rejects.toThrow('errors.attendance.lateNotDue');
  });

  it('takes loss of pay only once the leave part is approved, and nothing when it is refused', async () => {
    const real = lateLedgerInUse()!;
    const recorded: { ref: string; milliDays: number }[] = [];
    let refusing = false;
    registerLateLedger({
      ...real,
      // Half a day of leave is left: the other half is loss of pay.
      availableMilli: async () => 500,
      recordLossOfPay: async (_s, entry) => {
        if (refusing) throw new ConflictError('errors.attendance.periodClosed');
        recorded.push(entry);
        return { id: '00000000-0000-4000-8000-0000000000bb' };
      },
    });
    const settle = () => as(systemActor(t.orgId), settleLateLossOfPay);
    try {
      await lateOn('head', '2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04');
      await confirm('head', '2026-06', 1);
      expect(recorded).toEqual([]);
      expect(await settle()).toEqual({ recorded: 0, refused: 0 });
      expect((await openFor('head', '2026-05-26', '2026-06-25')).map((x) => x.kind)).toEqual([
        'awaiting_approval',
      ]);

      await reject((await rows('head'))[0]!.leaveAdjustmentId!);
      expect(await settle()).toEqual({ recorded: 0, refused: 0 });
      expect(recorded).toEqual([]);
      expect((await review('head', '2026-06'))!.deductions.map((d) => d.status)).toEqual([
        'proposed',
      ]);

      await confirm('head', '2026-06', 1);
      const made = (await rows('head')).find((d) => d.decision === 'confirmed')!;
      await approve(made.leaveAdjustmentId!);
      expect((await openFor('head', '2026-05-26', '2026-06-25')).map((x) => x.kind)).toEqual([
        'awaiting_loss_of_pay',
      ]);
      // Refused: counted, shown with its reason, and the close keeps waiting.
      refusing = true;
      expect(await settle()).toEqual({ recorded: 0, refused: 1 });
      expect((await review('head', '2026-06'))!.deductions[0]).toMatchObject({
        lopRecorded: false,
        lopRefusal: 'errors.attendance.periodClosed',
      });
      expect((await openFor('head', '2026-05-26', '2026-06-25')).map((x) => x.kind)).toEqual([
        'awaiting_loss_of_pay',
      ]);
      refusing = false;
      expect(await settle()).toEqual({ recorded: 1, refused: 0 });
      expect(await settle()).toEqual({ recorded: 0, refused: 0 });
      expect(recorded).toEqual([
        expect.objectContaining({ ref: `attendance.late:${made.id}`, milliDays: 500 }),
      ]);
      expect((await review('head', '2026-06'))!.deductions[0]).toMatchObject({
        status: 'confirmed',
        lopRecorded: true,
        lopRefusal: null,
      });
      expect(await openFor('head', '2026-05-26', '2026-06-25')).toEqual([]);
    } finally {
      registerAttendanceBridge();
    }
  });

  it('proposes for someone who left, or joined, inside the cycle', async () => {
    // Asha's last day is in August, before the month the cycle is named for.
    await db()
      .update(employments)
      .set({ endDate: '2026-08-31' })
      .where(eq(employments.personId, fx.persons.asha));
    await db()
      .update(employments)
      .set({ startDate: '2026-08-27' })
      .where(eq(employments.personId, fx.persons.bala));
    await lateOn('asha', '2026-08-26', '2026-08-27', '2026-08-28', '2026-08-31');
    await lateOn('bala', '2026-08-27', '2026-08-28', '2026-08-31', '2026-09-01');

    for (const [key, group] of [
      ['asha', ['2026-08-28', '2026-08-31']],
      ['bala', ['2026-08-31', '2026-09-01']],
    ] as const) {
      expect(await review(key, '2026-09')).toMatchObject({
        from: '2026-08-26',
        to: '2026-09-25',
        deductions: [{ ordinal: 1, status: 'proposed', arrivalDates: group }],
      });
      expect((await openFor(key, '2026-08-26', '2026-09-25')).map((x) => x.kind)).toEqual([
        'undecided',
      ]);
    }
  });

  // Last: it switches the rule off.
  it('keeps a decision in view, marked for review, when its rule is switched off', async () => {
    await changeRule('2026-04-20', { late_arrivals_per_deduction: ['count', '0'] });
    const person = (await review('lead', '2026-05'))!;
    expect(person.rule).toBeNull();
    const off = { status: 'confirmed', needsReview: [{ kind: 'rule_off', dates: [] }] };
    expect(person.deductions).toMatchObject([off, off]);
    await as(hr, (s) =>
      reverseLateDeduction(
        s,
        {
          personId: fx.persons.lead,
          month: '2026-05',
          ordinal: 1,
          reason: 'The rule was switched off.',
        },
        { now: NOW },
      ),
    );
    expect((await review('lead', '2026-05'))!.deductions[0]!.status).toBe('reversed');

    // With no rule anywhere near and nothing decided, the cycle is not even asked for.
    let asked = 0;
    registerCycleProvider(async () => {
      asked += 1;
      return null;
    });
    try {
      expect(await review('director', '2026-09')).toBeUndefined();
      expect(asked).toBe(0);
    } finally {
      registerAttendanceBridge();
    }
  });
});
