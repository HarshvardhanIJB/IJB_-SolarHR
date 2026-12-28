import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, eq, inArray } from '@solarhr/db/orm';
import {
  attendanceHolidayClaims,
  auditLog,
  leaveAdjustments,
  leaveCreditNotices,
  leaveHolidayCalendarVersions,
  leaveHolidays,
  leaveLedgerEntries,
  leaveLossOfPay,
  notifications,
  people,
  roleAssignments,
  roles,
  users,
} from '@solarhr/db';
import type { Actor } from '@solarhr/core';
import { createTemplate, dryRunImport, runImport } from '@solarhr/core/excel';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  loadDirectory,
  punch,
  recomputeDays,
  registerPeriodLock,
  resetSeams,
} from '@solarhr/module-attendance';
import {
  applyForLeave,
  balancesFor,
  convertAbsenceToLossOfPay,
  createCalendar,
  holidayImportSpec,
  holidaysAt,
  leaveTaken,
  listAdjustments,
  listCalendars,
  listLeaveTypes,
  lossOfPay,
  lossOfPayRegister,
  readPolicyMatrix,
  policyBook,
  registerLeaveSeams,
  remindOverdueCompOff,
  requestAdjustment,
  reverseLossOfPay,
  runAccrual,
  runCompOffExpiry,
  saveLeaveSettings,
  saveHolidays,
  saveLeaveType,
  startCalendarChange,
  statutoryShortfalls,
  submitCalendar,
  syncCompOffCredits,
  trustedSession,
  unusedCompOff,
} from './index';
import { grantRole, seedLeaveForTest } from './testing';
import { helpers, ist, pin } from './test-support';

/*
 * Database tests, part two: compensatory off from an approved holiday-work claim (once per claim,
 * with an expiry, a warning and an expiry job), loss of pay and its reversal across a closed period,
 * holiday calendars (approval, frozen drafts, specificity, recomputing attendance, Excel), manual
 * adjustments (maker cannot approve), leave types as data, and the comparison with the statutory pack.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('leave, part two (database)', () => {
  let t: SeededTestDatabase;
  let sameer: Actor;
  let farhan: Actor;
  let kavita: Actor;
  let vikram: Actor;
  let admin: Actor;
  let sameerId: string;
  let h: ReturnType<typeof helpers>;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
    h = helpers(t);
    sameer = await grantRole(t, 'employee', 'employee');
    farhan = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    kavita = await t.actor('hradmin');
    vikram = await grantRole(t, 'payroll', 'payroll');
    admin = await t.actor('admin');
    sameerId = t.id('person:POS-0005');
    registerLeaveSeams();
    pin(() => ist('2026-11-13', '10:00'));
    await h.as(kavita, (s) =>
      runAccrual(s, { from: '2026-01-01', to: '2026-11-13' }, { now: ist('2026-11-13', '10:00') }),
    );
  }, 240_000);
  afterAll(() => {
    pin(null);
    resetSeams();
    return t?.drop();
  });
  afterEach(() => {
    registerLeaveSeams();
    registerPeriodLock(null);
    pin(() => ist('2026-11-13', '10:00'));
  });

  describe('compensatory off', () => {
    it('credits one day per approved claim, once, with an expiry from policy', async () => {
      // Working the Demo Foundation Day (a holiday) raises a claim: grade L4 earns a compensatory day.
      pin(() => ist('2026-11-11', '18:00'));
      await h.as(sameer, (s) =>
        punch(
          s,
          { idempotencyKey: 'comp-off-in-1', source: 'web' },
          { now: ist('2026-11-11', '09:00') },
        ),
      );
      await h.as(sameer, (s) =>
        punch(
          s,
          { idempotencyKey: 'comp-off-out-1', source: 'web' },
          { now: ist('2026-11-11', '17:30') },
        ),
      );
      const [claim] = await t.client.db
        .select()
        .from(attendanceHolidayClaims)
        .where(eq(attendanceHolidayClaims.personId, sameerId));
      expect(claim).toMatchObject({ outcome: 'comp_off', status: 'pending' });
      await h.approve(farhan, claim!.id, ist('2026-11-12', '10:00'));
      // The decision time is real wall-clock in the claim; pin it so the expiry is a fixed date.
      await t.client.db
        .update(attendanceHolidayClaims)
        .set({ decidedAt: ist('2026-11-12', '10:00') })
        .where(eq(attendanceHolidayClaims.id, claim!.id));

      const first = await h.as(kavita, (s) =>
        syncCompOffCredits(
          s,
          { from: '2026-11-01', to: '2026-11-30' },
          { now: ist('2026-11-13', '10:00') },
        ),
      );
      expect(first).toMatchObject({ claims: 1, credited: 1 });
      const again = await h.as(kavita, (s) =>
        syncCompOffCredits(
          s,
          { from: '2026-11-01', to: '2026-11-30' },
          { now: ist('2026-11-13', '10:00') },
        ),
      );
      expect(again).toMatchObject({ credited: 0, alreadyCredited: 1 });
      const [credit] = await t.client.db
        .select()
        .from(leaveLedgerEntries)
        .where(eq(leaveLedgerEntries.sourceId, claim!.id));
      expect(credit).toMatchObject({
        kind: 'credit',
        milliDays: 1000,
        expiresOn: '2027-01-11',
        sourceType: 'comp_off',
      });
      // The credit is known by the day worked, not the day it was granted.
      expect(
        await h.as(kavita, (s) => unusedCompOff(s, { personId: sameerId, asOf: '2026-11-13' })),
      ).toEqual([expect.objectContaining({ earnedOn: '2026-11-11', remainingMilli: 1000 })]);
      expect(credit!.versionIds).toEqual(['leave_policy:demo:1']);
      expect(await h.balanceOf(sameerId, 'CO')).toBe(1000);
      const balances = await h.as(sameer, (s) =>
        balancesFor(s, { personId: sameerId, asOf: '2026-11-13' }),
      );
      expect(balances.find((b) => b.code === 'CO')!.expiring).toEqual([
        expect.objectContaining({ expiresOn: '2027-01-11', remainingMilli: 1000 }),
      ]);
    });

    it('tells the employee before the credit lapses (once), then expires what is unused (once)', async () => {
      const early = await h.as(kavita, (s) =>
        runCompOffExpiry(s, { now: ist('2026-12-01', '09:00') }),
      );
      expect(early).toEqual({ expired: 0, noticesSent: 0 });
      const warn = await h.as(kavita, (s) =>
        runCompOffExpiry(s, { now: ist('2027-01-06', '09:00') }),
      );
      expect(warn).toEqual({ expired: 0, noticesSent: 1 });
      expect(
        (await h.as(kavita, (s) => runCompOffExpiry(s, { now: ist('2027-01-07', '09:00') })))
          .noticesSent,
      ).toBe(0);
      expect(await t.client.db.select().from(leaveCreditNotices)).toHaveLength(1);
      const sent = await t.client.db.select().from(notifications);
      expect(sent.some((n) => n.eventKey === 'leave.comp_off.expiring')).toBe(true);

      const expired = await h.as(kavita, (s) =>
        runCompOffExpiry(s, { now: ist('2027-01-12', '09:00') }),
      );
      expect(expired.expired).toBe(1);
      expect(
        (await h.as(kavita, (s) => runCompOffExpiry(s, { now: ist('2027-01-13', '09:00') })))
          .expired,
      ).toBe(0);
      expect(await h.balanceOf(sameerId, 'CO')).toBe(0);
      const entries = await t.client.db
        .select()
        .from(leaveLedgerEntries)
        .where(
          and(eq(leaveLedgerEntries.personId, sameerId), eq(leaveLedgerEntries.kind, 'expiry')),
        );
      expect(entries).toHaveLength(1);
    });

    it('a credit used before it lapses does not expire', async () => {
      // A second claim, used at once by a leave request, leaves nothing to expire.
      await t.client.db.insert(attendanceHolidayClaims).values({
        orgId: t.orgId,
        personId: sameerId,
        workDate: '2026-11-07',
        dayKind: 'weekly_off',
        workedMinutes: 480,
        outcome: 'comp_off',
        status: 'approved',
        decidedAt: ist('2026-11-13', '09:00'),
      });
      await h.as(kavita, (s) =>
        syncCompOffCredits(
          s,
          { from: '2026-11-01', to: '2026-11-30' },
          { now: ist('2026-11-13', '10:00') },
        ),
      );
      const co = await h.typeId('CO');
      const row = await h.as(sameer, (s) =>
        applyForLeave(s, {
          leaveTypeId: co,
          fromDate: '2026-11-16',
          toDate: '2026-11-16',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Using my day off',
        }),
      );
      await h.approve(farhan, row.id, ist('2026-11-13', '11:00'));
      expect(await h.balanceOf(sameerId, 'CO')).toBe(0);
      const done = await h.as(kavita, (s) =>
        runCompOffExpiry(s, { now: ist('2027-03-01', '09:00') }),
      );
      expect(done.expired).toBe(0);
    });
  });

  describe('comp off not credited in time', () => {
    it('is raised with HR once, and only when the company set a due date', async () => {
      const [claim] = await t.client.db
        .insert(attendanceHolidayClaims)
        .values({
          orgId: t.orgId,
          personId: sameerId,
          workDate: '2026-10-25',
          dayKind: 'weekly_off',
          workedMinutes: 480,
          outcome: 'comp_off',
          status: 'pending',
        })
        .returning({ id: attendanceHolidayClaims.id });
      const remind = () =>
        h.as(kavita, (s) => remindOverdueCompOff(s, { now: ist('2026-11-13', '10:00') }));
      const reported = () =>
        t.client.db
          .select({ id: auditLog.id })
          .from(auditLog)
          .where(
            and(eq(auditLog.action, 'leave.comp_off.overdue'), eq(auditLog.entityId, claim!.id)),
          );

      // No due date set: nothing is overdue.
      expect(await remind()).toBe(0);
      await h.as(kavita, (s) => saveLeaveSettings(s, { compOffCreditDays: 7 }));
      // With nobody in HR to tell, nothing is counted as told.
      const hrAdmins = async (status: 'active' | 'disabled') => {
        const held = await t.client.db
          .select({ id: roleAssignments.userId })
          .from(roleAssignments)
          .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
          .where(and(eq(roles.orgId, t.orgId), eq(roles.key, 'hr_admin')));
        await t.client.db
          .update(users)
          .set({ status })
          .where(
            inArray(
              users.id,
              held.map((x) => x.id),
            ),
          );
      };
      await hrAdmins('disabled');
      expect(await remind()).toBe(0);
      expect(await reported()).toHaveLength(0);
      await hrAdmins('active');
      expect(await remind()).toBeGreaterThanOrEqual(1);
      expect(await reported()).toHaveLength(1);
      expect(await remind()).toBe(0);
      const sent = await t.client.db.select().from(notifications);
      expect(sent.some((n) => n.eventKey === 'leave.comp_off.overdue')).toBe(true);

      // Approved, and too long ago for the nightly credit ever to reach it.
      const [old] = await t.client.db
        .insert(attendanceHolidayClaims)
        .values({
          orgId: t.orgId,
          personId: sameerId,
          workDate: '2026-05-03',
          dayKind: 'weekly_off',
          workedMinutes: 480,
          outcome: 'comp_off',
          status: 'approved',
          decidedAt: ist('2026-05-04', '10:00'),
        })
        .returning({ id: attendanceHolidayClaims.id });
      expect(await remind()).toBeGreaterThanOrEqual(1);
      const [why] = await t.client.db
        .select({ after: auditLog.after })
        .from(auditLog)
        .where(and(eq(auditLog.action, 'leave.comp_off.overdue'), eq(auditLog.entityId, old!.id)));
      expect(why!.after).toMatchObject({ reason: 'too_old' });
      await h.as(kavita, (s) => saveLeaveSettings(s, { compOffCreditDays: null }));
    });
  });

  describe('comp off overdue, however many claims there are', () => {
    it('reads every overdue comp off claim, past a thousand others and a page at a time', async () => {
      const everyone = await t.client.db
        .select({ id: people.id })
        .from(people)
        .where(eq(people.orgId, t.orgId))
        .limit(20);
      const day = (n: number) =>
        new Date(Date.UTC(2026, 4, 1) + n * 86_400_000).toISOString().slice(0, 10);
      const claim = (personId: string, workDate: string, outcome: 'comp_off' | 'extra_pay') => ({
        orgId: t.orgId,
        personId,
        workDate,
        dayKind: 'weekly_off' as const,
        workedMinutes: 480,
        outcome,
        status: 'approved' as const,
        decidedAt: ist('2026-05-02', '10:00'),
      });
      // More than a thousand older claims that are not comp off at all.
      const others = everyone.flatMap(({ id }) =>
        Array.from({ length: Math.ceil(1100 / everyone.length) }, (_, n) =>
          claim(id, day(n), 'extra_pay'),
        ),
      );
      await t.client.db.insert(attendanceHolidayClaims).values(others).onConflictDoNothing();
      const owed = await t.client.db
        .insert(attendanceHolidayClaims)
        .values([0, 1, 2].map((n) => claim(sameerId, day(150 + n), 'comp_off')))
        .returning({ id: attendanceHolidayClaims.id });
      // Older than the two years the reminder reads.
      const [ancient] = await t.client.db
        .insert(attendanceHolidayClaims)
        .values(claim(sameerId, '2024-05-05', 'comp_off'))
        .returning({ id: attendanceHolidayClaims.id });
      await h.as(kavita, (s) => saveLeaveSettings(s, { compOffCreditDays: 7 }));
      await h.as(kavita, (s) =>
        remindOverdueCompOff(s, { now: ist('2026-11-13', '10:00'), pageSize: 2 }),
      );
      expect(
        await t.client.db
          .select({ id: auditLog.id })
          .from(auditLog)
          .where(
            and(eq(auditLog.action, 'leave.comp_off.overdue'), eq(auditLog.entityId, ancient!.id)),
          ),
      ).toEqual([]);
      const reported = await t.client.db
        .select({ id: auditLog.entityId })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, 'leave.comp_off.overdue'),
            inArray(
              auditLog.entityId,
              owed.map((c) => c.id),
            ),
          ),
        );
      expect(reported).toHaveLength(3);
      await h.as(kavita, (s) => saveLeaveSettings(s, { compOffCreditDays: null }));
    });
  });

  describe('loss of pay and its reversal', () => {
    let unpaidRequestId: string;
    let absenceEntryId: string;

    it('unpaid leave becomes dated loss of pay when approved, and shows in the export and in leave taken', async () => {
      const lop = await h.typeId('LOP');
      const row = await h.as(sameer, (s) =>
        applyForLeave(s, {
          leaveTypeId: lop,
          fromDate: '2026-11-09',
          toDate: '2026-11-09',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Personal work',
        }),
      );
      unpaidRequestId = row.id;
      expect(
        await t.client.db.select().from(leaveLossOfPay).where(eq(leaveLossOfPay.requestId, row.id)),
      ).toHaveLength(0);
      await h.approve(farhan, row.id, ist('2026-11-13', '11:30'));
      const entries = await t.client.db
        .select()
        .from(leaveLossOfPay)
        .where(eq(leaveLossOfPay.requestId, row.id));
      expect(entries).toEqual([
        expect.objectContaining({
          kind: 'entry',
          workDate: '2026-11-09',
          milliDays: 1000,
          source: 'unpaid_leave',
        }),
      ]);

      const exported = await h.as(vikram, (s) =>
        lossOfPay(s, { from: '2026-11-01', to: '2026-11-15' }),
      );
      expect(exported.days).toEqual([
        expect.objectContaining({ personId: sameerId, workDate: '2026-11-09', milliDays: 1000 }),
      ]);
      expect(exported.reversals).toEqual([]);
      const taken = await h.as(vikram, (s) =>
        leaveTaken(s, { from: '2026-11-01', to: '2026-11-30' }),
      );
      expect(taken.totals.find((x) => x.typeCode === 'LOP')).toMatchObject({
        paid: false,
        milliDays: 1000,
      });
      // The export is for payroll roles only.
      await expect(
        h.as(sameer, (s) => lossOfPay(s, { from: '2026-11-01', to: '2026-11-15' })),
      ).rejects.toThrow();
    });

    it('HR converts an absence to loss of pay, once, and only a real absence', async () => {
      await h.as(kavita, (s) =>
        recomputeDays(s, {
          personIds: [sameerId],
          from: '2026-11-04',
          to: '2026-11-05',
          now: ist('2026-11-13', '10:00'),
        }),
      );
      expect((await h.recordOf(sameerId, '2026-11-04'))!.status).toBe('absent');
      const entry = await h.as(kavita, (s) =>
        convertAbsenceToLossOfPay(s, {
          personId: sameerId,
          date: '2026-11-04',
          reason: 'No call, no show',
        }),
      );
      absenceEntryId = entry.id;
      expect(entry).toMatchObject({ source: 'absence', milliDays: 1000, kind: 'entry' });
      await expect(
        h.as(kavita, (s) =>
          convertAbsenceToLossOfPay(s, {
            personId: sameerId,
            date: '2026-11-04',
            reason: 'Again please',
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.alreadyLossOfPay' });
      await expect(
        h.as(kavita, (s) =>
          convertAbsenceToLossOfPay(s, {
            personId: sameerId,
            date: '2026-11-09',
            reason: 'Not absent at all',
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.notAbsent' });
      await expect(
        h.as(sameer, (s) =>
          convertAbsenceToLossOfPay(s, {
            personId: sameerId,
            date: '2026-11-05',
            reason: 'Convert my own',
          }),
        ),
      ).rejects.toThrow();
    });

    it('the register is append-only', async () => {
      await expect(
        t.client.db
          .update(leaveLossOfPay)
          .set({ milliDays: 500 })
          .where(eq(leaveLossOfPay.id, absenceEntryId)),
      ).rejects.toThrow();
      await expect(
        h.as(kavita, (s) =>
          s.tx.delete(leaveLossOfPay).where(eq(leaveLossOfPay.id, absenceEntryId)),
        ),
      ).rejects.toThrow();
    });

    it('refuses to change a closed period, and a correction after close is a reversal dated in the open period', async () => {
      registerPeriodLock(async (_s, { date }) => date <= '2026-11-15');
      // Nothing new can be added for a closed day: not unpaid leave, not an absence conversion.
      const lop = await h.typeId('LOP');
      await expect(
        h.as(sameer, (s) =>
          applyForLeave(s, {
            leaveTypeId: lop,
            fromDate: '2026-11-10',
            toDate: '2026-11-10',
            startPortion: 'full',
            endPortion: 'full',
            reason: 'Closed day',
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.periodClosed' });
      await expect(
        h.as(kavita, (s) =>
          convertAbsenceToLossOfPay(s, {
            personId: sameerId,
            date: '2026-11-05',
            reason: 'Closed already',
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.periodClosed' });

      // The correction is allowed: it is dated today (20 November), pointing at the closed day.
      pin(() => ist('2026-11-20', '10:00'));
      registerPeriodLock(async (_s, { date }) => date <= '2026-11-15');
      const reversal = await h.as(kavita, (s) =>
        reverseLossOfPay(
          s,
          { entryId: absenceEntryId, reason: 'Was on approved site duty' },
          { now: ist('2026-11-20', '10:00') },
        ),
      );
      expect(reversal).toMatchObject({
        kind: 'reversal',
        reversesId: absenceEntryId,
        workDate: '2026-11-04',
        effectiveOn: '2026-11-20',
      });
      await expect(
        h.as(kavita, (s) =>
          reverseLossOfPay(
            s,
            { entryId: absenceEntryId, reason: 'Twice by mistake' },
            { now: ist('2026-11-20', '10:00') },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.alreadyReversed' });

      // The closed period's export did not change; the open period carries the reversal.
      const closed = await h.as(vikram, (s) =>
        lossOfPay(s, { from: '2026-11-01', to: '2026-11-15' }),
      );
      expect(closed.days.map((d) => d.workDate).sort()).toEqual(['2026-11-04', '2026-11-09']);
      expect(closed.reversals).toEqual([]);
      const open = await h.as(vikram, (s) =>
        lossOfPay(s, { from: '2026-11-16', to: '2026-11-30' }),
      );
      expect(open.days).toEqual([]);
      expect(open.reversals).toEqual([
        expect.objectContaining({
          reversesId: absenceEntryId,
          originalWorkDate: '2026-11-04',
          effectiveOn: '2026-11-20',
        }),
      ]);
      expect(open.totals).toEqual([
        expect.objectContaining({ personId: sameerId, netMilli: -1000 }),
      ]);
      const register = await h.as(kavita, (s) =>
        lossOfPayRegister(s, { from: '2026-11-01', to: '2026-11-30' }),
      );
      expect(register.find((r) => r.id === absenceEntryId)!.reversedById).toBe(reversal.id);
    });

    it('cancelling approved unpaid leave before it starts reverses its loss of pay', async () => {
      pin(() => ist('2026-11-13', '10:00'));
      const lop = await h.typeId('LOP');
      const row = await h.as(sameer, (s) =>
        applyForLeave(s, {
          leaveTypeId: lop,
          fromDate: '2026-11-25',
          toDate: '2026-11-25',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Unpaid then cancelled',
        }),
      );
      await h.approve(farhan, row.id, ist('2026-11-13', '12:00'));
      const { cancelLeave } = await import('./index');
      await h.as(sameer, (s) => cancelLeave(s, { requestId: row.id }));
      const mine = await t.client.db
        .select()
        .from(leaveLossOfPay)
        .where(eq(leaveLossOfPay.requestId, row.id));
      expect(mine.map((m) => m.kind).sort()).toEqual(['entry', 'reversal']);
      expect(unpaidRequestId).toBeTruthy();

      // The correction is dated the day it was made (13 November), before the leave day (25 November).
      // The period of the leave day sees it as a correction of one of its own days, whenever it was made;
      // the period it was made in sees it as a correction made there; neither list changes meaning.
      const reversalId = mine.find((m) => m.kind === 'reversal')!.id;
      const ofDay = await h.as(vikram, (s) =>
        lossOfPay(s, { from: '2026-11-16', to: '2026-11-30', personIds: [sameerId] }),
      );
      expect(ofDay.days).toEqual([expect.objectContaining({ workDate: '2026-11-25' })]);
      expect(ofDay.reversals.map((r) => r.id)).not.toContain(reversalId);
      expect(ofDay.reversalsOfDays).toEqual([
        expect.objectContaining({
          id: reversalId,
          originalWorkDate: '2026-11-25',
          effectiveOn: '2026-11-13',
        }),
      ]);
      const madeThere = await h.as(vikram, (s) =>
        lossOfPay(s, { from: '2026-11-01', to: '2026-11-15', personIds: [sameerId] }),
      );
      expect(madeThere.reversals.map((r) => r.id)).toContain(reversalId);
      expect(madeThere.reversalsOfDays.map((r) => r.id)).not.toContain(reversalId);
      // Same permission and scope as the rest of the export.
      await expect(
        h.as(sameer, (s) => lossOfPay(s, { from: '2026-11-16', to: '2026-11-30' })),
      ).rejects.toThrow();
    });
  });

  describe('holiday calendars', () => {
    it('a change is a draft that freezes on submit and publishes only through approval; attendance is recomputed', async () => {
      pin(() => ist('2026-11-13', '10:00'));
      await h.as(kavita, (s) =>
        recomputeDays(s, {
          personIds: [sameerId],
          from: '2026-11-05',
          to: '2026-11-05',
          now: ist('2026-11-13', '10:00'),
        }),
      );
      expect((await h.recordOf(sameerId, '2026-11-05'))!.status).toBe('absent');

      const [calendar] = await h.as(kavita, (s) => listCalendars(s, { year: 2026 }));
      expect(calendar!.published!.holidayCount).toBe(7);
      const draft = await h.as(kavita, (s) => startCalendarChange(s, calendar!.id));
      await h.as(kavita, (s) =>
        saveHolidays(s, {
          versionId: draft.id,
          holidays: [
            ...[
              ['2026-01-26', 'Republic Day', 'fixed'],
              ['2026-08-15', 'Independence Day', 'fixed'],
              ['2026-10-02', 'Gandhi Jayanti', 'fixed'],
              ['2026-11-11', 'Demo Foundation Day', 'fixed'],
              ['2026-12-25', 'Christmas Day', 'fixed'],
              ['2026-11-20', 'Demo Regional Festival', 'optional'],
              ['2026-12-04', 'Demo Harvest Day', 'optional'],
            ].map(([date, label, kind]) => ({
              date: date!,
              label: label!,
              kind: kind as 'fixed' | 'optional',
            })),
            { date: '2026-11-05', label: 'Demo Test Holiday', kind: 'fixed' as const },
          ],
        }),
      );
      // A second open version is refused, an employee cannot touch calendars, and the draft freezes on submit.
      await expect(h.as(kavita, (s) => startCalendarChange(s, calendar!.id))).rejects.toMatchObject(
        { code: 'errors.leave.calendarHasOpenVersion' },
      );
      await expect(
        h.as(sameer, (s) => saveHolidays(s, { versionId: draft.id, holidays: [] })),
      ).rejects.toThrow();
      await h.as(kavita, (s) => submitCalendar(s, draft.id, { now: ist('2026-11-13', '10:00') }));
      await expect(
        h.as(kavita, (s) => saveHolidays(s, { versionId: draft.id, holidays: [] })),
      ).rejects.toMatchObject({ code: 'errors.leave.calendarFrozen' });
      await expect(
        t.client.db.insert(leaveHolidays).values({
          orgId: t.orgId,
          versionId: draft.id,
          date: '2026-11-06',
          label: 'Sneaked in',
          kind: 'fixed',
        }),
      ).rejects.toThrow();
      expect((await h.recordOf(sameerId, '2026-11-05'))!.status).toBe('absent'); // not published yet

      await expect(h.approve(kavita, draft.id, ist('2026-11-13', '11:00'))).rejects.toThrow(); // the maker cannot publish
      await h.approve(admin, draft.id, ist('2026-11-13', '11:00'));
      const rows = await t.client.db
        .select()
        .from(leaveHolidayCalendarVersions)
        .where(eq(leaveHolidayCalendarVersions.calendarId, calendar!.id));
      expect(rows.map((r) => r.status).sort()).toEqual(['published', 'superseded']);
      const record = await h.recordOf(sameerId, '2026-11-05');
      expect(record!.status).toBe('holiday');
      expect(record!.holidayLabel).toBe('Demo Test Holiday');
    });

    it('a more specific calendar names the holiday before a wider one', async () => {
      const t0 = trustedSession(await h.as(kavita, async (s) => s));
      void t0;
      const seat = await h.as(kavita, async (s) =>
        (await loadDirectory(s, [sameerId], '2026-11-05', '2026-11-05')).seatOf(
          sameerId,
          '2026-11-05',
        ),
      );
      expect(seat).toBeTruthy();
      const state = seat!.stateCode!;
      const calendar = await h.as(kavita, (s) =>
        createCalendar(s, {
          year: 2026,
          name: 'State holidays 2026',
          scopeType: 'state',
          scopeRef: state,
        }),
      );
      await h.as(kavita, (s) =>
        saveHolidays(s, {
          versionId: calendar.open!.id,
          holidays: [{ date: '2026-11-05', label: 'State Test Day', kind: 'fixed' }],
        }),
      );
      await h.as(kavita, (s) =>
        submitCalendar(s, calendar.open!.id, { now: ist('2026-11-13', '10:00') }),
      );
      await h.approve(admin, calendar.open!.id, ist('2026-11-13', '12:00'));
      const found = await h.as(kavita, (s) =>
        holidaysAt(s, {
          from: '2026-11-05',
          to: '2026-11-05',
          legalEntityId: seat!.legalEntityId,
          locationId: seat!.locationId,
          stateCode: state,
        }),
      );
      expect(found).toEqual([{ date: '2026-11-05', label: 'State Test Day' }]);
      // A person at another state sees the wider calendar's name.
      const other = await h.as(kavita, (s) =>
        holidaysAt(s, {
          from: '2026-11-05',
          to: '2026-11-05',
          legalEntityId: null,
          locationId: null,
          stateCode: state === 'MH' ? 'GJ' : 'MH',
        }),
      );
      expect(other).toEqual([{ date: '2026-11-05', label: 'Demo Test Holiday' }]);
      expect((await h.recordOf(sameerId, '2026-11-05'))!.holidayLabel).toBe('State Test Day');
    });

    it('refuses a calendar that already exists, a holiday outside its year and an empty submission', async () => {
      await expect(
        h.as(kavita, (s) =>
          createCalendar(s, { year: 2026, name: 'Again', scopeType: 'all', scopeRef: null }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.calendarExists' });
      const calendar = await h.as(kavita, (s) =>
        createCalendar(s, { year: 2027, name: 'Holidays 2027', scopeType: 'all', scopeRef: null }),
      );
      await expect(
        h.as(kavita, (s) =>
          saveHolidays(s, {
            versionId: calendar.open!.id,
            holidays: [{ date: '2026-01-01', label: 'Wrong year', kind: 'fixed' }],
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.holidayDate' });
      await expect(h.as(kavita, (s) => submitCalendar(s, calendar.open!.id))).rejects.toMatchObject(
        { code: 'errors.leave.calendarEmpty' },
      );
    });

    it('imports calendars from Excel as drafts through the kit, and never publishes', async () => {
      const template = await h.as(kavita, (s) => createTemplate(s, holidayImportSpec));
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(Buffer.from(template) as never);
      const sheet = book.getWorksheet('Data')!;
      sheet.spliceRows(2, sheet.rowCount); // drop the example rows
      sheet.addRow([2028, 'All', undefined, '2028-01-26', 'Republic Day', 'Fixed']);
      sheet.addRow([2028, 'All', undefined, '2028-08-15', 'Independence Day', 'Fixed']);
      sheet.addRow([2028, 'All', undefined, '2028-11-14', 'Demo Optional Day', 'Optional']);
      const good = Buffer.from(await book.xlsx.writeBuffer());
      const report = await h.as(kavita, (s) =>
        dryRunImport(s, holidayImportSpec, { fileName: 'holidays.xlsx', bytes: good }),
      );
      expect(report.ok).toBe(true);

      // A row in the wrong year is caught.
      sheet.addRow([2028, 'All', undefined, '2027-12-25', 'Wrong year', 'Fixed']);
      const bad = Buffer.from(await book.xlsx.writeBuffer());
      const rejected = await h.as(kavita, (s) =>
        dryRunImport(s, holidayImportSpec, { fileName: 'bad.xlsx', bytes: bad }),
      );
      expect(rejected.ok).toBe(false);

      const result = await runImport(t.client.db, kavita, holidayImportSpec, {
        fileName: 'holidays.xlsx',
        bytes: good,
      });
      expect(result).toMatchObject({
        status: 'committed',
        summary: { calendars: 1, created: 1, holidays: 3 },
      });
      const calendars = await h.as(kavita, (s) => listCalendars(s, { year: 2028 }));
      expect(calendars[0]!.published).toBeNull();
      expect(calendars[0]!.open).toMatchObject({ status: 'draft', holidayCount: 3 });
      // An employee may not import.
      await expect(
        h.as(sameer, (s) =>
          dryRunImport(s, holidayImportSpec, { fileName: 'x.xlsx', bytes: good }),
        ),
      ).rejects.toThrow();
    });

    it('optional holidays are picked as leave, one day, from the person’s own calendar', async () => {
      const oh = await h.typeId('OH');
      pin(() => ist('2026-11-13', '10:00'));
      await expect(
        h.as(sameer, (s) =>
          applyForLeave(s, {
            leaveTypeId: oh,
            fromDate: '2026-11-18',
            toDate: '2026-11-18',
            startPortion: 'full',
            endPortion: 'full',
            reason: 'Not an optional day',
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.notOptionalHoliday' });
      const row = await h.as(sameer, (s) =>
        applyForLeave(s, {
          leaveTypeId: oh,
          fromDate: '2026-11-20',
          toDate: '2026-11-20',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'My optional holiday',
        }),
      );
      expect(row.milliDays).toBe(1000);
      await h.approve(farhan, row.id, ist('2026-11-13', '13:00'));
      expect(
        (
          await h.as(sameer, (s) => balancesFor(s, { personId: sameerId, asOf: '2026-11-13' }))
        ).find((b) => b.code === 'OH')!.takenYearMilli,
      ).toBe(1000);
    });
  });

  describe('manual adjustments', () => {
    it('are decided through approval: the maker cannot approve and a balance cannot go below zero', async () => {
      const el = await h.typeId('EL');
      const before = await h.balanceOf(sameerId, 'EL');
      const row = await h.as(kavita, (s) =>
        requestAdjustment(
          s,
          {
            personId: sameerId,
            leaveTypeId: el,
            milliDays: 2000,
            reason: 'Carried over by agreement',
          },
          { now: ist('2026-11-13', '10:00') },
        ),
      );
      expect(row.status).toBe('pending');
      expect(await h.balanceOf(sameerId, 'EL')).toBe(before);
      await expect(h.approve(kavita, row.id, ist('2026-11-13', '10:30'))).rejects.toThrow();
      await h.approve(admin, row.id, ist('2026-11-13', '10:30'));
      expect(await h.balanceOf(sameerId, 'EL')).toBe(before + 2000);
      const [saved] = await t.client.db
        .select()
        .from(leaveAdjustments)
        .where(eq(leaveAdjustments.id, row.id));
      expect(saved!.status).toBe('approved');
      expect((await h.as(kavita, (s) => listAdjustments(s, { personId: sameerId }))).length).toBe(
        1,
      );
      await expect(
        h.as(kavita, (s) =>
          requestAdjustment(s, {
            personId: sameerId,
            leaveTypeId: el,
            milliDays: -300_000,
            reason: 'Far too much taken away',
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.adjustmentBelowZero' });
      await expect(
        h.as(sameer, (s) =>
          requestAdjustment(s, {
            personId: sameerId,
            leaveTypeId: el,
            milliDays: 1000,
            reason: 'Give me more days',
          }),
        ),
      ).rejects.toThrow();
    });
  });

  describe('leave types are data', () => {
    it('creates a custom type, changes it as a new version and keeps the old one for earlier dates', async () => {
      const made = await h.as(kavita, (s) =>
        saveLeaveType(s, {
          code: 'STUDY',
          name: 'Study leave',
          category: 'custom',
          effectiveFrom: '2026-01-01',
          paid: true,
          halfDaysAllowed: false,
          documentAfterDays: 3,
          accrues: false,
          eligibleGender: null,
          eligibleEmploymentTypes: ['permanent'],
        }),
      );
      expect(made.version).toMatchObject({ paid: true, documentAfterDays: 3 });
      const changed = await h.as(kavita, (s) =>
        saveLeaveType(s, {
          id: made.id,
          code: 'STUDY',
          name: 'Study leave',
          category: 'custom',
          effectiveFrom: '2026-12-01',
          paid: false,
          halfDaysAllowed: true,
          documentAfterDays: null,
          accrues: false,
          eligibleGender: null,
          eligibleEmploymentTypes: [],
        }),
      );
      expect(changed.version).toMatchObject({ paid: false, halfDaysAllowed: true });
      const before = await h.as(kavita, (s) => listLeaveTypes(s, { asOf: '2026-11-30' }));
      expect(before.find((x) => x.code === 'STUDY')!.version).toMatchObject({
        paid: true,
        effectiveTo: '2026-11-30',
      });
      await expect(
        h.as(kavita, (s) =>
          saveLeaveType(s, {
            id: made.id,
            code: 'STUDY',
            name: 'Study leave',
            category: 'custom',
            effectiveFrom: '2026-06-01',
            paid: true,
            halfDaysAllowed: false,
            documentAfterDays: null,
            accrues: false,
            eligibleGender: null,
            eligibleEmploymentTypes: [],
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.versionNotLater' });
      await expect(
        h.as(kavita, (s) =>
          saveLeaveType(s, {
            code: 'study',
            name: 'Duplicate',
            category: 'custom',
            effectiveFrom: '2026-01-01',
            paid: true,
            halfDaysAllowed: false,
            documentAfterDays: null,
            accrues: false,
            eligibleGender: null,
            eligibleEmploymentTypes: [],
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.typeCodeTaken' });
      await expect(
        h.as(sameer, (s) =>
          saveLeaveType(s, {
            code: 'NOPE',
            name: 'Not allowed',
            category: 'custom',
            effectiveFrom: '2026-01-01',
            paid: true,
            halfDaysAllowed: false,
            documentAfterDays: null,
            accrues: false,
            eligibleGender: null,
            eligibleEmploymentTypes: [],
          }),
        ),
      ).rejects.toThrow();
    });
  });

  describe('the policy and the statutory minimum', () => {
    it('reads the matrix from the rule pack and flags a policy below the statutory minimum, without copying it', async () => {
      const book = await h.as(kavita, (s) => policyBook(s));
      const matrix = readPolicyMatrix(book, '2026-11-13', ['L4'], ['EL', 'CL']);
      expect(matrix!.fields.find((f) => f.name === 'annual_days')!.values['L4']!['EL']).toBe('18');
      // Treat "unpaid leave" (policy 0 days) as casual leave: its entitlement is below any statutory casual minimum.
      const flags = statutoryShortfalls(book, {
        date: '2026-11-13',
        stateCode: 'MH',
        grades: ['L4'],
        types: [{ code: 'LOP', category: 'casual' }],
      });
      for (const flag of flags) {
        expect(flag.policyMilli).toBeLessThan(flag.statutoryMilli);
        expect(flag.statutoryVersionId).toMatch(/leave_statutory/);
      }
    });
  });
});
