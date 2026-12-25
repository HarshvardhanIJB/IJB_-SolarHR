import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, leaveLedgerEntries, notifications } from '@solarhr/db';
import {
  resubmitRequest,
  sendBackRequest,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { resetSeams } from '@solarhr/module-attendance';
import {
  applyForLeave,
  cancelLeave,
  leaveTaken,
  lossOfPay,
  listLeaveRequests,
  listLeaveTypes,
  listYearEndWaiting,
  overrideLeave,
  periodBalances,
  requestEarlyEnd,
  registerLeaveSeams,
  saveLeaveType,
  withdrawSentBackLeave,
  type LeaveApplication,
  type TypeRules,
} from './index';
import { grantRole, seedLeaveForTest } from './testing';
import { helpers, ist, pin } from './test-support';

/*
 * A request sent back keeps its days held: who may let it go, and what counts them meanwhile.
 * Invented rules; Sundays and the second and fourth Saturdays are off in the demo roster.
 */

const gate = await databaseTestGate();

const RULES: Record<string, TypeRules> = {
  EL: { notice: [{ moreThanDays: 0, amount: 7, unit: 'days' }], sandwich: true },
  CL: { emergency: { toldWithinHours: 2 } },
  LOP: { sandwich: true },
};

describe.skipIf(!gate.available)('sent-back leave (database)', () => {
  let t: SeededTestDatabase;
  let sameer: Actor;
  let manager: Actor;
  let kavita: Actor;
  let sameerId: string;
  let h: ReturnType<typeof helpers>;
  const now = ist('2026-11-06', '10:00');

  const application = async (code: string, date: string): Promise<LeaveApplication> => ({
    leaveTypeId: await h.typeId(code),
    fromDate: date,
    toDate: date,
    startPortion: 'full',
    endPortion: 'full',
    reason: 'Rules test',
  });
  const apply = async (code: string, date: string, to = date) => {
    const input = { ...(await application(code, date)), toDate: to };
    return h.as(sameer, (s) => applyForLeave(s, input, { now }));
  };
  const sendBack = async (requestId: string) => {
    const approval = await h.approvalOf(requestId);
    await h.as(manager, (s) =>
      sendBackRequest(s, approval.id, { comment: 'Please look again.' }, { now }),
    );
    return approval;
  };
  const statusOf = async (id: string) =>
    (await h.as(sameer, (s) => listLeaveRequests(s, { personId: sameerId }))).find(
      (r) => r.id === id,
    )!.status;
  const named = async () =>
    (await h.as(kavita, (s) => listYearEndWaiting(s, { now })))
      .filter((w) => w.reason === 'sentBack')
      .map((w) => w.request!.id);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
    h = helpers(t);
    sameer = await grantRole(t, 'employee', 'employee');
    manager = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    kavita = await t.actor('hradmin');
    sameerId = t.id('person:POS-0005');
    registerLeaveSeams();
    pin(() => now);
    for (const code of Object.keys(RULES)) {
      await t.client.db.insert(leaveLedgerEntries).values({
        orgId: t.orgId,
        personId: sameerId,
        leaveTypeId: await h.typeId(code),
        kind: 'adjustment',
        milliDays: 8000,
        effectiveOn: '2026-01-02',
        sourceType: 'adjustment',
        idempotencyKey: `held-test:${code}`,
      });
    }
    await withScope(t.client.db, systemActor(t.orgId), async (s) => {
      for (const type of await listLeaveTypes(s, { asOf: '2026-11-06' })) {
        const rules = RULES[type.code];
        const v = type.version;
        if (!rules || !v) continue;
        await saveLeaveType(s, {
          id: type.id,
          code: type.code,
          name: type.name,
          category: type.category as 'earned',
          effectiveFrom: '2026-02-01',
          paid: v.paid,
          halfDaysAllowed: v.halfDaysAllowed,
          documentAfterDays: v.documentAfterDays,
          accrues: v.accrues,
          eligibleGender: null,
          eligibleEmploymentTypes: [],
          rules,
        });
      }
    });
  }, 240_000);
  afterAll(() => {
    pin(null);
    resetSeams();
    return t?.drop();
  });

  it('keeps the days off between a request sent back and the one approved beside it', async () => {
    // A Friday and the Monday after it, over the fourth Saturday and the Sunday.
    const friday = await apply('EL', '2026-11-27');
    const monday = await apply('EL', '2026-11-30');
    expect(monday.milliDays).toBe(3000);
    const approval = await sendBack(friday.id);
    await h.approve(manager, monday.id, now);
    expect(await h.balanceOf(sameerId, 'EL')).toBe(5000);
    await h.as(sameer, (s) => resubmitRequest(s, approval.id, {}, { now }));
    await h.approve(manager, friday.id, now);
    expect(await h.balanceOf(sameerId, 'EL')).toBe(4000);
  });

  it('lets HR withdraw a request sent back and left there, which the screen names', async () => {
    const row = await apply('EL', '2026-12-15');
    await sendBack(row.id);
    expect(await named()).toContain(row.id);
    await expect(
      h.as(manager, (s) => withdrawSentBackLeave(s, { requestId: row.id }, { now })),
    ).rejects.toThrow('errors.core.accessDenied');
    await h.as(kavita, (s) => withdrawSentBackLeave(s, { requestId: row.id }, { now }));
    expect(await statusOf(row.id)).toBe('withdrawn');
    expect(await named()).not.toContain(row.id);
    // Its date is free again.
    await apply('EL', '2026-12-15');
  });

  it('lets the person withdraw what HR filed for them, waiting or sent back, and tells HR', async () => {
    const file = async () => {
      const input = await application('EL', '2026-11-09');
      return h.as(kavita, (s) =>
        overrideLeave(
          s,
          { ...input, personId: sameerId, overrideReason: 'Filed for them while they were away.' },
          { now },
        ),
      );
    };
    const withdraw = async (id: string) => {
      await h.as(sameer, (s) => cancelLeave(s, { requestId: id }, { now }));
      expect(await statusOf(id)).toBe('withdrawn');
      const trail = await t.client.db
        .select({ actor: auditLog.actorUserId })
        .from(auditLog)
        .where(and(eq(auditLog.entityId, id), eq(auditLog.action, 'leave.request.cancel')));
      expect(trail).toEqual([{ actor: sameer.userId }]);
    };
    const told = async () =>
      (await t.client.db.select().from(notifications)).filter(
        (n) => n.eventKey === 'leave.request.withdrawn_by_person' && n.userId === kavita.userId,
      ).length;
    const waiting = await file();
    await withdraw(waiting.id);
    expect(await told()).toBe(1);
    const sentBack = await file();
    await sendBack(sentBack.id);
    await withdraw(sentBack.id);
    expect(await told()).toBe(2);
  });

  it('answers as the records stood: approvals, early ends and cancellations made later left out', async () => {
    pin(() => now);
    // Records are timed by the real clock; a pause keeps one moment apart from the next.
    const moment = async () => {
      await new Promise((done) => setTimeout(done, 1500));
      const at = new Date();
      await new Promise((done) => setTimeout(done, 1500));
      return at;
    };
    const started = await apply('CL', '2026-12-21', '2026-12-23');
    const upcoming = await apply('CL', '2027-01-12');
    const asked = await moment();
    await h.approve(manager, started.id, now);
    await h.approve(manager, upcoming.id, now);
    const closed = await moment();

    const later = ist('2026-12-22', '10:00');
    pin(() => later);
    const early = await h.as(sameer, (s) =>
      requestEarlyEnd(
        s,
        { requestId: started.id, cancelFrom: '2026-12-23', reason: 'Back sooner than planned' },
        { now: later },
      ),
    );
    await h.approve(manager, early.id, later);
    await h.as(sameer, (s) => cancelLeave(s, { requestId: upcoming.id }, { now: later }));

    const range = { from: '2026-12-01', to: '2027-01-31' };
    const taken = async (recordedUpTo?: Date) =>
      (
        await h.as(kavita, (s) => leaveTaken(s, { ...range, personIds: [sameerId], recordedUpTo }))
      ).days
        .filter((d) => d.typeCode === 'CL')
        .map((d) => d.date);
    const used = async (recordedUpTo?: Date) => {
      const rows = await h.as(kavita, (s) =>
        periodBalances(s, { ...range, personIds: [sameerId], recordedUpTo }),
      );
      return rows.find((r) => r.typeCode === 'CL')!.takenMilli;
    };
    const whole = ['2026-12-21', '2026-12-22', '2026-12-23', '2027-01-12'];
    expect(await taken()).toEqual(['2026-12-21', '2026-12-22']);
    expect(await taken(closed)).toEqual(whole);
    expect(await taken(asked)).toEqual([]);
    expect(await used()).toBe(2000);
    expect(await used(closed)).toBe(4000);
    expect(await used(asked)).toBe(0);
    pin(() => now);
  }, 30_000);

  /* Leave without pay with a balance, so that the statement, the loss of pay and the days all see it. */
  const threeReaders = async (from: string, to: string) => {
    const balances = await h.as(kavita, (s) =>
      periodBalances(s, { personIds: [sameerId], from, to }),
    );
    const register = await h.as(kavita, (s) => lossOfPay(s, { from, to, personIds: [sameerId] }));
    const days = await h.as(kavita, (s) => leaveTaken(s, { from, to, personIds: [sameerId] }));
    const sum = (rows: { milliDays: number }[]) => rows.reduce((a, r) => a + r.milliDays, 0);
    return [
      balances.find((r) => r.typeCode === 'LOP')?.takenMilli ?? 0,
      sum(register.days) - sum(register.reversalsOfDays),
      sum(days.days.filter((d) => d.typeCode === 'LOP')),
    ];
  };

  it('counts the same days in all three readers, through a cancelled neighbour', async () => {
    pin(() => now);
    const approved = async (date: string) => {
      const row = await apply('LOP', date);
      await h.approve(manager, row.id, now);
      return row;
    };
    // Friday first: Monday carries the second Saturday and the Sunday, before its own date.
    const friday = await approved('2027-02-12');
    const monday = await approved('2027-02-15');
    expect(monday.milliDays).toBe(3000);
    expect(await threeReaders('2027-02-10', '2027-02-16')).toEqual([4000, 4000, 4000]);
    await h.as(sameer, (s) => cancelLeave(s, { requestId: friday.id }, { now }));
    expect(await threeReaders('2027-02-10', '2027-02-16')).toEqual([1000, 1000, 1000]);

    // Monday first: Friday carries the fourth Saturday and the Sunday, after its own date.
    await approved('2027-03-01');
    const late = await approved('2027-02-26');
    expect(late.milliDays).toBe(3000);
    expect(await threeReaders('2027-02-22', '2027-02-28')).toEqual([3000, 3000, 3000]);
    // Just the days off: found although neither request has a date of its own among them.
    expect((await threeReaders('2027-02-27', '2027-02-28'))[2]).toBe(2000);
  });

  it('asks no second telling of a request that was in time when filed', async () => {
    const row = await apply('CL', '2026-11-19');
    const approval = await sendBack(row.id);
    // Past the deadline for telling, on the day itself.
    const after = ist('2026-11-19', '18:00');
    pin(() => after);
    await h.as(sameer, (s) => resubmitRequest(s, approval.id, {}, { now: after }));
    expect((await h.approvalOf(row.id)).status).toBe('pending');
    pin(() => now);
  });
});
