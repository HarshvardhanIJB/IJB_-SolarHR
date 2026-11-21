import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, leaveLedgerEntries, leaveRequests } from '@solarhr/db';
import type { Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { resetSeams } from '@solarhr/module-attendance';
import {
  applyForLeave,
  balancesFor,
  cancelLeave,
  extendLeave,
  ledgerFor,
  listLeaveRequests,
  previewLeave,
  registerLeaveSeams,
  requestEarlyEnd,
  runAccrual,
  teamCalendar,
  whoIsOut,
} from './index';
import { addEmployeeLogin, grantRole, seedLeaveForTest } from './testing';
import { helpers, ist, pin } from './test-support';

/*
 * Database tests: accrual and the append-only ledger, applying for two and a half days around a
 * holiday, approval by the reporting manager (the maker cannot approve), overlaps, cancelling and
 * ending early, the attendance seams, and scope (self, team, all). People are the invented demo staff;
 * every date is fixed and the module's clock is pinned, so the tests pass at any hour and on any day.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('leave (database)', () => {
  let t: SeededTestDatabase;
  let sameer: Actor; // employee, seat POS-0005, reports to Farhan
  let farhan: Actor; // manager, seat POS-0004
  let kavita: Actor; // HR administrator
  let lakshmi: Actor; // another employee (POS-0007) in another line
  let sameerId: string;
  let lakshmiId: string;
  let h: ReturnType<typeof helpers>;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
    h = helpers(t);
    sameer = await grantRole(t, 'employee', 'employee');
    farhan = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    kavita = await t.actor('hradmin');
    sameerId = t.id('person:POS-0005');
    lakshmiId = t.id('person:POS-0007');
    lakshmi = await addEmployeeLogin(t, { name: 'Lakshmi Demo-Test', personId: lakshmiId });
    registerLeaveSeams();
    // Everything below is as of Friday 6 November 2026, unless a test moves it.
    pin(() => ist('2026-11-06', '10:00'));
    await h.as(kavita, (s) =>
      runAccrual(s, { from: '2026-01-01', to: '2026-11-06' }, { now: ist('2026-11-06', '10:00') }),
    );
  }, 240_000);
  afterAll(() => {
    pin(null);
    return t?.drop();
  });
  beforeEach(() => registerLeaveSeams());
  afterEach(() => {
    pin(() => ist('2026-11-06', '10:00'));
  });

  describe('accrual and the ledger', () => {
    it('credits each month by the policy, with the rule version that produced it', async () => {
      const ledger = await h.as(sameer, async (s) =>
        ledgerFor(s, { personId: sameerId, leaveTypeId: await h.typeId('EL') }),
      );
      // January to November: eleven monthly credits of 18 days a year (1.5 a month) for a mid grade.
      const credits = ledger.filter((e) => e.kind === 'credit');
      expect(credits).toHaveLength(11);
      expect(credits[0]!.versionIds).toEqual(['leave_policy:demo:1']);
      // The rule is named in words for the screen: the pack's name and when that version took effect.
      expect(credits[0]!.rules['leave_policy:demo:1']).toEqual({
        label: 'Leave policy by grade and leave type',
        effectiveFrom: '2026-01-01',
      });
      expect(credits[0]!.explanation.map((x) => x.code)).toEqual(
        expect.arrayContaining(['accrual.period', 'accrual.base']),
      );
      expect(credits.every((e) => e.explanation.every((x) => Array.isArray(x.versionIds)))).toBe(
        true,
      );
    });

    it('is idempotent: a second run, or a late one, adds nothing', async () => {
      const before = await t.client.db.select().from(leaveLedgerEntries);
      const again = await h.as(kavita, (s) =>
        runAccrual(
          s,
          { from: '2026-01-01', to: '2026-11-06' },
          { now: ist('2026-11-06', '10:00') },
        ),
      );
      expect(again.credited).toBe(0);
      const after = await t.client.db.select().from(leaveLedgerEntries);
      expect(after.length).toBe(before.length);
    });

    it('is append-only: the application role cannot change or delete an entry, nor can the owner', async () => {
      const [entry] = await t.client.db.select().from(leaveLedgerEntries).limit(1);
      await expect(
        h.as(kavita, (s) =>
          s.tx
            .update(leaveLedgerEntries)
            .set({ milliDays: 1 })
            .where(eq(leaveLedgerEntries.id, entry!.id)),
        ),
      ).rejects.toThrow();
      await expect(
        h.as(kavita, (s) =>
          s.tx.delete(leaveLedgerEntries).where(eq(leaveLedgerEntries.id, entry!.id)),
        ),
      ).rejects.toThrow();
      await expect(
        t.client.db
          .update(leaveLedgerEntries)
          .set({ milliDays: 1 })
          .where(eq(leaveLedgerEntries.id, entry!.id)),
      ).rejects.toThrow();
    });

    it('shows balances by type with what is available, pending and accrued this year', async () => {
      const balances = await h.as(sameer, (s) =>
        balancesFor(s, { personId: sameerId, asOf: '2026-11-06' }),
      );
      const el = balances.find((b) => b.code === 'EL')!;
      expect(el.eligible).toBe(true);
      expect(el.balanceMilli).toBe(el.accruedYearMilli);
      expect(el.balanceMilli).toBeGreaterThan(10_000);
      expect(balances.find((b) => b.code === 'ML')!.eligible).toBe(false); // maternity: not for this person
      expect(balances.find((b) => b.code === 'OH')!.accruedYearMilli).toBe(2000);
    });
  });

  describe('two and a half days around a holiday', () => {
    let requestId: string;

    it('counts the days, skipping the holiday (the preview and the request agree)', async () => {
      const input = {
        leaveTypeId: await h.typeId('EL'),
        fromDate: '2026-11-09',
        toDate: '2026-11-12',
        startPortion: 'full' as const,
        endPortion: 'first_half' as const,
        reason: 'Family function',
      };
      const preview = await h.as(sameer, (s) => previewLeave(s, input));
      expect(preview.ok).toBe(true);
      expect(preview.totalMilli).toBe(2500);
      expect(preview.days.find((d) => d.date === '2026-11-11')).toMatchObject({
        skipped: 'holiday',
        label: 'Demo Foundation Day',
      });
      const row = await h.as(sameer, (s) => applyForLeave(s, input));
      requestId = row.id;
      expect(row.milliDays).toBe(2500);
      expect(row.status).toBe('pending');
    });

    it('does not move the balance until it is approved', async () => {
      const before = await h.balanceOf(sameerId, 'EL');
      const balances = await h.as(sameer, (s) =>
        balancesFor(s, { personId: sameerId, asOf: '2026-11-06' }),
      );
      expect(balances.find((b) => b.code === 'EL')!.pendingMilli).toBe(2500);
      expect(balances.find((b) => b.code === 'EL')!.balanceMilli).toBe(before);
    });

    it('refuses an overlapping request but lets the other half of a day be used', async () => {
      const base = {
        leaveTypeId: await h.typeId('CL'),
        startPortion: 'full' as const,
        endPortion: 'full' as const,
        reason: 'Overlap test',
      };
      await expect(
        h.as(sameer, (s) =>
          applyForLeave(s, { ...base, fromDate: '2026-11-10', toDate: '2026-11-10' }),
        ),
      ).rejects.toMatchObject({ code: 'errors.leave.overlap' });
      // Thursday the 12th is leave in the first half only: the second half is free.
      const second = await h.as(sameer, (s) =>
        applyForLeave(s, {
          ...base,
          fromDate: '2026-11-12',
          toDate: '2026-11-12',
          startPortion: 'second_half',
          endPortion: 'second_half',
        }),
      );
      expect(second.milliDays).toBe(500);
      await h.as(sameer, (s) => cancelLeave(s, { requestId: second.id }));
    });

    it('the maker cannot approve; the reporting manager can, and the ledger and attendance follow', async () => {
      const approval = await h.approvalOf(requestId);
      await expect(h.approve(sameer, requestId, ist('2026-11-06', '11:00'))).rejects.toThrow();
      // Someone outside the line cannot decide it either.
      await expect(h.approve(lakshmi, requestId, ist('2026-11-06', '11:00'))).rejects.toThrow();
      const before = await h.balanceOf(sameerId, 'EL');
      await h.approve(farhan, requestId, ist('2026-11-06', '11:00'));
      expect(approval.id).toBeTruthy();
      expect(await h.balanceOf(sameerId, 'EL')).toBe(before - 2500);
      const [row] = await t.client.db
        .select()
        .from(leaveRequests)
        .where(eq(leaveRequests.id, requestId));
      expect(row!.status).toBe('approved');
      const [debit] = await t.client.db
        .select()
        .from(leaveLedgerEntries)
        .where(
          and(eq(leaveLedgerEntries.sourceId, requestId), eq(leaveLedgerEntries.kind, 'debit')),
        );
      expect(debit!.milliDays).toBe(-2500);
    });

    it('shows the days as on leave in attendance once they come, and the holiday as a holiday', async () => {
      pin(() => ist('2026-11-13', '10:00'));
      const { recomputeDays } = await import('@solarhr/module-attendance');
      await h.as(kavita, (s) =>
        recomputeDays(s, {
          personIds: [sameerId],
          from: '2026-11-09',
          to: '2026-11-13',
          now: ist('2026-11-13', '10:00'),
        }),
      );
      expect((await h.recordOf(sameerId, '2026-11-09'))!.status).toBe('on_leave');
      expect((await h.recordOf(sameerId, '2026-11-10'))!.status).toBe('on_leave');
      expect((await h.recordOf(sameerId, '2026-11-11'))!.status).toBe('holiday');
      expect((await h.recordOf(sameerId, '2026-11-11'))!.holidayLabel).toBe('Demo Foundation Day');
      expect((await h.recordOf(sameerId, '2026-11-12'))!.flags).toContain('half_day_leave');
    });

    it('recomputes attendance at once when leave covers days that have already passed', async () => {
      pin(() => ist('2026-11-06', '12:00'));
      const row = await h.as(sameer, async (s) =>
        applyForLeave(s, {
          leaveTypeId: await h.typeId('SL'),
          fromDate: '2026-11-03',
          toDate: '2026-11-03',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Fever',
        }),
      );
      expect((await h.recordOf(sameerId, '2026-11-03'))?.status).not.toBe('on_leave');
      await h.approve(farhan, row.id, ist('2026-11-06', '12:30'));
      expect((await h.recordOf(sameerId, '2026-11-03'))!.status).toBe('on_leave');
    });
  });

  describe('rules the policy sets', () => {
    it('refuses what the policy refuses: too long, too late, not enough balance, half days of a type that has none', async () => {
      const casual = await h.typeId('CL');
      const apply = (over: Record<string, unknown>) =>
        h.as(sameer, (s) =>
          applyForLeave(s, {
            leaveTypeId: casual,
            fromDate: '2026-11-17',
            toDate: '2026-11-17',
            startPortion: 'full',
            endPortion: 'full',
            reason: 'Rule test',
            ...over,
          } as Parameters<typeof applyForLeave>[1]),
        );
      await expect(apply({ fromDate: '2026-11-17', toDate: '2026-11-20' })).rejects.toMatchObject({
        code: 'errors.leave.tooLong',
      });
      await expect(apply({ fromDate: '2026-10-20', toDate: '2026-10-20' })).rejects.toMatchObject({
        code: 'errors.leave.tooLate',
      });
      await expect(apply({ leaveTypeId: await h.typeId('CO') })).rejects.toMatchObject({
        code: 'errors.leave.insufficient',
      });
      await expect(apply({ leaveTypeId: await h.typeId('ML') })).rejects.toMatchObject({
        code: 'errors.leave.notEligible',
      });
      await expect(
        apply({
          leaveTypeId: await h.typeId('CO'),
          startPortion: 'first_half',
          endPortion: 'first_half',
        }),
      ).rejects.toMatchObject({ code: 'errors.leave.halfDaysNotAllowed' });
      await expect(apply({ fromDate: '2026-11-22', toDate: '2026-11-22' })).rejects.toMatchObject({
        code: 'errors.leave.nothingToCount',
      }); // a Sunday
    });

    it('asks for a document once a request is longer than the type allows, and approval waits for it', async () => {
      const sick = await h.typeId('SL');
      const row = await h.as(sameer, (s) =>
        applyForLeave(s, {
          leaveTypeId: sick,
          fromDate: '2026-12-02',
          toDate: '2026-12-04',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Long illness',
        }),
      );
      expect(row.documentRequired).toBe(true);
      await expect(h.approve(farhan, row.id, ist('2026-11-06', '13:00'))).rejects.toMatchObject({
        code: 'errors.leave.documentRequired',
      });
      await h.as(sameer, (s) => cancelLeave(s, { requestId: row.id }));
    });
  });

  describe('cancelling, extending and ending early', () => {
    it('cancelling before the start is the employee’s own action: balance returns and an audit entry is written', async () => {
      const casual = await h.typeId('CL');
      const row = await h.as(sameer, (s) =>
        applyForLeave(s, {
          leaveTypeId: casual,
          fromDate: '2026-12-14',
          toDate: '2026-12-15',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Trip',
        }),
      );
      await h.approve(farhan, row.id, ist('2026-11-06', '14:00'));
      const taken = await h.balanceOf(sameerId, 'CL');
      const cancelled = await h.as(sameer, (s) => cancelLeave(s, { requestId: row.id }));
      expect(cancelled.status).toBe('cancelled');
      expect(await h.balanceOf(sameerId, 'CL')).toBe(taken + 2000);
      const audits = await t.client.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, row.id), eq(auditLog.action, 'leave.request.cancel')));
      expect(audits).toHaveLength(1);
      // Another person's request is not theirs to cancel.
      await expect(h.as(lakshmi, (s) => cancelLeave(s, { requestId: row.id }))).rejects.toThrow();
    });

    it('withdraws a request that is still waiting', async () => {
      const row = await h.as(sameer, async (s) =>
        applyForLeave(s, {
          leaveTypeId: await h.typeId('EL'),
          fromDate: '2026-12-21',
          toDate: '2026-12-21',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Waiting one',
        }),
      );
      const withdrawn = await h.as(sameer, (s) => cancelLeave(s, { requestId: row.id }));
      expect(withdrawn.status).toBe('withdrawn');
    });

    it('extends as a linked new request that starts after the first', async () => {
      const el = await h.typeId('EL');
      const first = await h.as(sameer, (s) =>
        applyForLeave(s, {
          leaveTypeId: el,
          fromDate: '2026-12-07',
          toDate: '2026-12-08',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Start of break',
        }),
      );
      await h.approve(farhan, first.id, ist('2026-11-06', '15:00'));
      const next = await h.as(sameer, (s) =>
        extendLeave(s, { requestId: first.id, toDate: '2026-12-10', reason: 'Need a bit more' }),
      );
      expect(next.extendsRequestId).toBe(first.id);
      expect(next.fromDate).toBe('2026-12-09');
      expect(next.milliDays).toBe(2000);
      await h.as(sameer, (s) => cancelLeave(s, { requestId: next.id }));
      await h.as(sameer, (s) => cancelLeave(s, { requestId: first.id }));
    });

    it('leave that has started is ended early only through approval; days from that date come back', async () => {
      const casual = await h.typeId('CL');
      pin(() => ist('2026-11-16', '09:00'));
      const row = await h.as(sameer, (s) =>
        applyForLeave(
          s,
          {
            leaveTypeId: casual,
            fromDate: '2026-11-16',
            toDate: '2026-11-18',
            startPortion: 'full',
            endPortion: 'full',
            reason: 'Short break',
          },
          { now: ist('2026-11-16', '09:00') },
        ),
      );
      await h.approve(farhan, row.id, ist('2026-11-16', '09:30'));
      pin(() => ist('2026-11-17', '09:00'));
      await expect(
        h.as(sameer, (s) =>
          cancelLeave(s, { requestId: row.id }, { now: ist('2026-11-17', '09:00') }),
        ),
      ).rejects.toMatchObject({
        code: 'errors.leave.startedNeedsApproval',
      });
      const taken = await h.balanceOf(sameerId, 'CL');
      const early = await h.as(sameer, (s) =>
        requestEarlyEnd(
          s,
          { requestId: row.id, cancelFrom: '2026-11-18', reason: 'Back sooner' },
          { now: ist('2026-11-17', '09:00') },
        ),
      );
      await expect(h.approve(sameer, early.id, ist('2026-11-17', '10:00'))).rejects.toThrow();
      await h.approve(farhan, early.id, ist('2026-11-17', '10:00'));
      const [after] = await t.client.db
        .select()
        .from(leaveRequests)
        .where(eq(leaveRequests.id, row.id));
      expect(after!.effectiveTo).toBe('2026-11-17');
      expect(after!.status).toBe('approved');
      expect(await h.balanceOf(sameerId, 'CL')).toBe(taken + 1000);
    });
  });

  describe('scope and the team calendar', () => {
    it('shows an employee only their own requests, a manager their team’s, HR everyone’s', async () => {
      const mine = await h.as(sameer, (s) => listLeaveRequests(s));
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((r) => r.personId === sameerId)).toBe(true);
      expect(await h.as(lakshmi, (s) => listLeaveRequests(s))).toHaveLength(0);
      const manager = await h.as(farhan, (s) => listLeaveRequests(s));
      expect(manager.some((r) => r.personId === sameerId)).toBe(true);
      const hr = await h.as(kavita, (s) => listLeaveRequests(s));
      expect(hr.length).toBeGreaterThanOrEqual(manager.length);
    });

    it('refuses balances of someone outside the caller’s scope', async () => {
      await expect(
        h.as(lakshmi, (s) => balancesFor(s, { personId: sameerId, asOf: '2026-11-06' })),
      ).rejects.toMatchObject({ code: 'errors.core.notFound' });
      expect(
        (await h.as(farhan, (s) => balancesFor(s, { personId: sameerId, asOf: '2026-11-06' })))
          .length,
      ).toBeGreaterThan(0);
    });

    it('lists who is out on a day for a manager, and nothing for someone with no team', async () => {
      const out = await h.as(farhan, (s) => whoIsOut(s, '2026-11-09'));
      expect(out.out.map((o) => o.personId)).toContain(sameerId);
      const calendar = await h.as(farhan, (s) =>
        teamCalendar(s, { from: '2026-11-01', to: '2026-11-30' }),
      );
      expect(calendar.entries.some((e) => e.personId === sameerId && e.status === 'approved')).toBe(
        true,
      );
      expect((await h.as(lakshmi, (s) => whoIsOut(s, '2026-11-09'))).out).toHaveLength(0);
    });
  });

  afterAll(() => resetSeams());
});
