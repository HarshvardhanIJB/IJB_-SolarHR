import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  notifications,
  periodCloseReminders,
  periodCloseSettings,
  periodClosePeriods,
} from '@solarhr/db';
import { AccessDeniedError, withScope, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { zonedMs } from '@solarhr/module-attendance/client';
import {
  closedDays,
  listCycleSettings,
  periodsFor,
  runReminderJob,
  saveCycleSettings,
  signOff,
} from './index';
import {
  addEmployeeLogin,
  createTeamFixture,
  seedPeriodCloseForTest,
  type TeamFixture,
} from './testing';

/*
 * Database tests of the reminder job and the cycle settings. The period is 26 August to 25
 * September 2026 with its cut-off on 30 September (invented cycle, 26th to 25th, five days), and every
 * time is a fixed instant, so the tests pass at any hour and on any day.
 */

const gate = await databaseTestGate();
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));

describe.skipIf(!gate.available)('reminders and cycle settings (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let lead: Actor;
  let head: Actor;
  let employee: Actor;
  let periodId: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const run = (date: string, hhmm = '08:00') =>
    runReminderJob(t.client.db, { now: ist(date, hhmm) });
  const remindersTo = async (actor: Actor) =>
    (
      await t.client.db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, actor.userId!),
            eq(notifications.eventKey, 'period_close.signoff.reminder'),
          ),
        )
    ).length;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'WPR' });
    const mk = (key: 'director' | 'head' | 'lead' | 'asha', roleKey: string) =>
      addEmployeeLogin(t, { name: fx.names[key], personId: fx.persons[key], roleKey });
    await mk('director', 'hiring_manager');
    head = await mk('head', 'hiring_manager');
    lead = await mk('lead', 'hiring_manager');
    employee = await mk('asha', 'employee');
    hr = await t.actor('hradmin');
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: '2026-09-10', to: '2026-09-10' }),
    );
    periodId = period!.id;
  }, 300_000);
  afterAll(() => t?.drop());

  describe('reminders', () => {
    it('start only once the period has ended and the first interval is reached', async () => {
      expect(periodId).toBeTruthy();
      // The demo organisation has cycles too, so the job counts are not asserted: this team's are.
      await run('2026-09-24'); // the period is still running
      await run('2026-09-26'); // four days to the cut-off: no interval yet
      expect(await remindersTo(lead)).toBe(0);
      expect(await remindersTo(head)).toBe(0);
      expect(
        await t.client.db
          .select()
          .from(periodCloseReminders)
          .where(eq(periodCloseReminders.periodId, periodId)),
      ).toEqual([]);
    });

    it('remind a manager whose team is ready to confirm, once per interval', async () => {
      await run('2026-09-27'); // three days before: the first interval
      expect(await remindersTo(lead)).toBe(1);
      // The head waits for the level below: not reminded yet.
      expect(await remindersTo(head)).toBe(0);
      // A second run, the same morning or later the same day, adds nothing.
      expect((await run('2026-09-27')).reminded).toBe(0);
      expect((await run('2026-09-27', '20:00')).reminded).toBe(0);
      expect((await run('2026-09-28')).reminded).toBe(0); // two days: still inside the same interval
      expect(await remindersTo(lead)).toBe(1);
      // The next interval is one day before.
      await run('2026-09-29');
      expect(await remindersTo(lead)).toBe(2);
      const rows = await t.client.db
        .select()
        .from(periodCloseReminders)
        .where(eq(periodCloseReminders.periodId, periodId));
      expect(rows.map((r) => r.offsetDays).sort()).toEqual([1, 3]);
    });

    it('stop for a confirmed team, and a late first run sends one reminder for the most urgent interval', async () => {
      await as(lead, (s) => signOff(s, { periodId }, { now: ist('2026-09-29', '12:00') }));
      await run('2026-09-30');
      // The lead is done; the head is now ready and has never been reminded: one message, not three.
      expect(await remindersTo(lead)).toBe(2);
      expect(await remindersTo(head)).toBe(1);
      const headRows = await t.client.db
        .select()
        .from(periodCloseReminders)
        .where(
          and(
            eq(periodCloseReminders.periodId, periodId),
            eq(periodCloseReminders.recipientUserId, head.userId!),
          ),
        );
      expect(headRows.map((r) => r.offsetDays).sort()).toEqual([0, 1, 3]);
      expect((await run('2026-09-30', '23:00')).reminded).toBe(0);
    });

    it('never mentions attendance details', async () => {
      const [n] = await t.client.db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, lead.userId!),
            eq(notifications.eventKey, 'period_close.signoff.reminder'),
          ),
        )
        .limit(1);
      expect(JSON.stringify(n)).not.toMatch(/absent|late|salary|loss of pay/i);
    });
  });

  describe('cycle settings', () => {
    it('are readable by HR and refused to an employee', async () => {
      const list = await as(hr, (s) => listCycleSettings(s));
      const mine = list.find((x) => x.legalEntityId === fx.entityId)!;
      expect(mine).toMatchObject({
        startDay: 26,
        cutOffDays: 5,
        reminderDays: [3, 1, 0],
        entityCode: 'WPR',
      });
      await expect(as(employee, (s) => listCycleSettings(s))).rejects.toBeInstanceOf(
        AccessDeniedError,
      );
      await expect(
        as(employee, (s) =>
          saveCycleSettings(s, {
            legalEntityId: fx.entityId,
            effectiveFrom: '2027-01-01',
            startDay: 1,
            cutOffDays: 3,
            reminderDays: [1],
          }),
        ),
      ).rejects.toBeInstanceOf(AccessDeniedError);
    });

    it('apply only after the periods that already exist, and are checked', async () => {
      const input = {
        legalEntityId: fx.entityId,
        startDay: 1,
        cutOffDays: 3,
        reminderDays: [2, 0],
      };
      // A period around September already exists: a change from then on would re-cut it.
      await expect(
        as(hr, (s) => saveCycleSettings(s, { ...input, effectiveFrom: '2026-09-01' })),
      ).rejects.toThrow('errors.periodClose.cycleBeforePeriods');
      await expect(
        as(hr, (s) =>
          saveCycleSettings(s, { ...input, startDay: 29, effectiveFrom: '2027-01-01' }),
        ),
      ).rejects.toThrow('errors.periodClose.badStartDay');
      await expect(
        as(hr, (s) =>
          saveCycleSettings(s, { ...input, reminderDays: [-1], effectiveFrom: '2027-01-01' }),
        ),
      ).rejects.toThrow('errors.periodClose.badReminders');
    });

    it('make the new cycle follow the old one with no gap, and keep the old version as history', async () => {
      await as(hr, (s) =>
        saveCycleSettings(s, {
          legalEntityId: fx.entityId,
          startDay: 1,
          cutOffDays: 3,
          reminderDays: [2, 0],
          effectiveFrom: '2026-12-01',
        }),
      );
      const rows = await t.client.db
        .select()
        .from(periodCloseSettings)
        .where(eq(periodCloseSettings.legalEntityId, fx.entityId));
      expect(rows.map((r) => [r.effectiveFrom, r.effectiveTo, r.startDay]).sort()).toEqual([
        ['2026-01-26', '2026-11-30', 26],
        ['2026-12-01', null, 1],
      ]);
      const periods = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: '2026-11-20', to: '2027-02-10' }),
      );
      expect(periods.map((p) => [p.fromDate, p.toDate, p.cutOffDate])).toEqual([
        ['2026-10-26', '2026-11-25', '2026-11-30'],
        // The short period starts under the old cycle, so it keeps the old cut-off (five days).
        ['2026-11-26', '2026-11-30', '2026-12-05'],
        ['2026-12-01', '2026-12-31', '2027-01-03'],
        ['2027-01-01', '2027-01-31', '2027-02-03'],
        ['2027-02-01', '2027-02-28', '2027-03-03'],
      ]);
      // The database refuses overlapping periods and moving a period's dates.
      await expect(
        t.client.db
          .update(periodClosePeriods)
          .set({ toDate: '2026-12-02' })
          .where(eq(periodClosePeriods.id, periods[1]!.id)),
      ).rejects.toThrow();
    });
  });

  describe('the closed-day marker', () => {
    it('is empty while nothing is closed', async () => {
      const marks = await as(hr, (s) =>
        closedDays(s, { personIds: [fx.persons.asha], from: '2026-08-26', to: '2026-09-25' }),
      );
      expect(marks).toEqual([]);
    });
  });
});
