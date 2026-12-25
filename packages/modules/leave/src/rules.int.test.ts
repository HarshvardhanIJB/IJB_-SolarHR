import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull, ne } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  auditLog,
  employments,
  leaveEncashments,
  leaveLedgerEntries,
  leaveRotationPostings,
  leaveCancellations,
  leaveRequests,
  leaveTypeVersions,
  leaveYearEndLines,
  leaveYearEndRuns,
  locations,
  payrollAdjustmentTypes,
  people,
  roleAssignments,
} from '@solarhr/db';
import {
  loadActor,
  rejectRequest,
  resubmitRequest,
  sendBackRequest,
  systemActor,
  withScope,
  withdrawRequest,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { recomputeDays, resetSeams } from '@solarhr/module-attendance';
import {
  applyForLeave,
  balancesFor,
  cancelLeave,
  listLeaveRequests,
  lossOfPayRegister,
  periodBalances,
  recordLeaveLossOfPay,
  recordPenaltyLossOfPay,
  reverseLossOfPay,
  submitLeaveType,
  listTypeChanges,
  listEncashments,
  myEncashOptions,
  requestEarlyEnd,
  requestAdjustment,
  claimEncashments,
  debitEncashment,
  markEncashmentPaid,
  releaseEncashment,
  reverseRequestLossOfPay,
  unclosedYearEndMilli,
  requestEncashment,
  proposeLeaveYearStart,
  readLeaveSettings,
  registerEncashmentValuer,
  runRotationGrants,
  savePosting,
  listAbsenceAlerts,
  listYearEndWaiting,
  listYearEnds,
  overrideLeave,
  overrideOptions,
  previewLeave,
  previewOverride,
  proposeYearEnd,
  registerLeaveSeams,
  runAbsenceAlerts,
  runAccrual,
  runLeaveRulesJob,
  saveLeaveSettings,
  saveLeaveType,
  submitYearEnd,
  listLeaveTypes,
  type LeaveApplication,
  type TypeRules,
} from './index';
import { addEmployeeLogin, grantRole, seedLeaveForTest } from './testing';
import { helpers, ist, pin } from './test-support';

/*
 * The company's rules against the database: each refusal says which rule and what would be allowed,
 * HR may set one aside with a second approver, the year end moves nothing until approved and nothing
 * twice, and HR is told of absence without leave. Invented rules; the demo roster has Sundays and the
 * second and fourth Saturdays off, and 11 November 2026 is a holiday.
 */

const gate = await databaseTestGate();

const RULES: Record<string, TypeRules> = {
  EL: {
    notice: [{ moreThanDays: 0, amount: 7, unit: 'days' }],
    sandwich: true,
    yearEnd: { mode: 'carry', capDays: 5, excess: 'lapse' },
  },
  CL: { stretchAcrossRequests: true, notWith: ['EL'], yearEnd: { mode: 'lapse' } },
  LOP: { afterExhausted: ['CL'], twoApprovals: true },
};

describe.skipIf(!gate.available)('company leave rules (database)', () => {
  let t: SeededTestDatabase;
  let sameer: Actor;
  let kavita: Actor;
  let second: Actor;
  let lakshmi: Actor;
  let sameerId: string;
  let lakshmiId: string;
  let h: ReturnType<typeof helpers>;
  const now = ist('2026-11-06', '10:00');

  const application = async (
    code: string,
    fromDate: string,
    toDate = fromDate,
  ): Promise<LeaveApplication> => ({
    leaveTypeId: await h.typeId(code),
    fromDate,
    toDate,
    startPortion: 'full',
    endPortion: 'full',
    reason: 'Rules test',
  });
  const apply = async (code: string, from: string, to = from) => {
    const input = await application(code, from, to);
    return h.as(sameer, (s) => applyForLeave(s, input, { now }));
  };
  const preview = async (code: string, from: string, to = from) => {
    const input = await application(code, from, to);
    return h.as(sameer, (s) => previewLeave(s, input, { now }));
  };

  /** The person record of a seeded staff login. */
  const personOf = async (actor: Actor) => {
    const [row] = await t.client.db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, t.orgId), eq(people.userId, actor.userId!)));
    return row!.id;
  };
  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
    h = helpers(t);
    sameer = await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    second = await grantRole(t, 'director', 'hr_admin', { type: 'all' });
    kavita = await t.actor('hradmin');
    sameerId = t.id('person:POS-0005');
    lakshmiId = t.id('person:POS-0007');
    lakshmi = await addEmployeeLogin(t, { name: 'Lakshmi Demo-Rules', personId: lakshmiId });
    registerLeaveSeams();
    pin(() => now);
    // One person joins in July and one leaves in June, for the year end to tell apart.
    await t.client.db
      .update(employments)
      .set({ startDate: '2026-07-01' })
      .where(eq(employments.personId, t.id('person:POS-0008')));
    await t.client.db
      .update(employments)
      .set({ endDate: '2026-06-30' })
      .where(eq(employments.personId, t.id('person:POS-0006')));
    await h.as(kavita, (s) => runAccrual(s, { from: '2026-01-01', to: '2026-11-06' }, { now }));
    // The rules are written as seeded data; a person's own change to them is tested below.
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

  it('refuses short notice with the earliest day that would be allowed', async () => {
    await expect(apply('EL', '2026-11-09')).rejects.toMatchObject({
      code: 'errors.leave.shortNotice',
      params: { amount: 7, unit: 'days', earliest: '2026-11-13' },
    });
  });

  it('counts the days off enclosed by earned leave, and shows which', async () => {
    const result = await preview('EL', '2026-11-13', '2026-11-16');
    expect(result.ok).toBe(true);
    expect(result.totalMilli).toBe(4000);
    expect(result.days.filter((d) => d.sandwiched).map((d) => d.date)).toEqual([
      '2026-11-14',
      '2026-11-15',
    ]);
    const row = await apply('EL', '2026-11-13', '2026-11-16');
    expect(row.milliDays).toBe(4000);
  });

  it('refuses casual leave that runs into earned leave, and allows it a working day later', async () => {
    await expect(apply('CL', '2026-11-17')).rejects.toMatchObject({
      code: 'errors.leave.joinedType',
      params: { type: 'Earned leave' },
    });
    expect((await preview('CL', '2026-11-18')).ok).toBe(true);
  });

  it('limits a stretch made of two requests', async () => {
    await apply('CL', '2026-11-23', '2026-11-24');
    await expect(apply('CL', '2026-11-25', '2026-11-26')).rejects.toMatchObject({
      code: 'errors.leave.stretchTooLong',
      params: { days: 3, alreadyMilli: 2000, leftMilli: 1000 },
    });
  });

  it('refuses leave without pay while paid leave is left', async () => {
    const result = await preview('LOP', '2026-11-30');
    expect(result.problems.map((p) => p.code)).toEqual(['errors.leave.exhaustFirst']);
  });

  it('lets HR set a refusal aside, decided by someone else', async () => {
    const input = await application('EL', '2026-11-09');
    const overrideReason = 'The site could not wait for the usual notice.';
    await expect(
      h.as(sameer, (s) =>
        overrideLeave(s, { ...input, personId: sameerId, overrideReason }, { now }),
      ),
    ).rejects.toThrow();
    const row = await h.as(kavita, (s) =>
      overrideLeave(s, { ...input, personId: sameerId, overrideReason }, { now }),
    );
    expect(row.details.override?.problems.map((p) => p.code)).toEqual(['errors.leave.shortNotice']);
    // The manager still decides it, then somebody in HR other than the one who filed it.
    await expect(h.approve(kavita, row.id, now)).rejects.toThrow();
    await h.approve(await t.actor('manager'), row.id, now);
    await expect(h.approve(kavita, row.id, now)).rejects.toThrow();
    await h.approve(second, row.id, now);
    const done = await h.as(sameer, (s) => listLeaveRequests(s, { personId: sameerId }));
    expect(done.find((r) => r.id === row.id)!.status).toBe('approved');
  });

  it('keeps two approvals on an override, and lets nobody file their own', async () => {
    const input = await application('LOP', '2026-12-28');
    const overrideReason = 'Paid leave is being kept for a family event.';
    const row = await h.as(kavita, (s) =>
      overrideLeave(s, { ...input, personId: sameerId, overrideReason }, { now }),
    );
    expect((await h.approvalOf(row.id)).entityType).toBe('leave.override_two_step');
    const mine = await personOf(kavita);
    const own = { ...input, personId: mine, overrideReason };
    await expect(h.as(kavita, (s) => overrideLeave(s, own, { now }))).rejects.toThrow(
      'errors.leave.ownOverride',
    );
    await expect(h.as(kavita, (s) => previewOverride(s, own, { now }))).rejects.toThrow(
      'errors.leave.ownOverride',
    );
    const offered = await h.as(kavita, (s) => overrideOptions(s));
    expect(offered.people.map((x) => x.id)).not.toContain(mine);
    // HR filed it, so HR takes it back.
    const filed = await h.approvalOf(row.id);
    await h.as(kavita, (s) => withdrawRequest(s, filed.id, { comment: null }, { now }));
  });

  it('proposes the year end, moves nothing until a second person approves, and nothing twice', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    await h.as(kavita, (s) =>
      runAccrual(s, { from: '2026-11-01', to: '2026-12-31' }, { now: january }),
    );
    // Leave of the old year still waiting is decided first: those lines are not proposed.
    const early1 = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    const waiting = await h.as(sameer, (s) =>
      listLeaveRequests(s, { personId: sameerId, status: ['pending'] }),
    );
    expect(waiting.length).toBeGreaterThan(0);
    const proposed = async () =>
      t.client.db.select().from(leaveYearEndLines).where(eq(leaveYearEndLines.personId, sameerId));
    expect(early1.lines).toBeGreaterThan(0);
    expect((await proposed()).length).toBe(0);
    for (const request of waiting) {
      await h.as(sameer, (s) => cancelLeave(s, { requestId: request.id }, { now: january }));
    }
    const before = {
      casual: await h.balanceOf(sameerId, 'CL'),
      earned: await h.balanceOf(sameerId, 'EL'),
    };
    expect(before.casual).toBeGreaterThan(0);
    // Days about to lapse are not offered to leave in the new year.
    const early = await application('CL', '2027-01-12');
    const refused = await h.as(sameer, (s) => previewLeave(s, early, { now: january }));
    expect(refused.problems.map((p) => p.code)).toContain('errors.leave.insufficient');

    const proposal = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    expect(proposal).toMatchObject({ yearFrom: '2026-01-01', yearTo: '2026-12-31' });
    expect(proposal.lines).toBeGreaterThan(0);
    const people = (await t.client.db.select().from(leaveYearEndLines)).map((l) => l.personId);
    // Whoever joined inside the year is closed; whoever left is settled instead.
    expect(people).toContain(t.id('person:POS-0008'));
    expect(people).not.toContain(t.id('person:POS-0006'));
    expect(await h.balanceOf(sameerId, 'CL')).toBe(before.casual);
    await h.as(kavita, (s) => submitYearEnd(s, proposal.runId!, { now: january }));
    expect(await h.balanceOf(sameerId, 'CL')).toBe(before.casual);
    await expect(h.approve(kavita, proposal.runId!, january)).rejects.toThrow();
    await h.approve(second, proposal.runId!, january);

    expect(await h.balanceOf(sameerId, 'CL')).toBe(0);
    expect(await h.balanceOf(sameerId, 'EL')).toBe(Math.min(before.earned, 5000));
    // The approver's own lines were sent on; the sender approves those.
    const [passed] = await t.client.db
      .select({ id: leaveYearEndRuns.id })
      .from(leaveYearEndRuns)
      .where(eq(leaveYearEndRuns.status, 'pending'));
    const approvers = await personOf(second);
    const theirs = await t.client.db
      .select({ personId: leaveYearEndLines.personId })
      .from(leaveYearEndLines)
      .where(eq(leaveYearEndLines.runId, passed!.id));
    expect(theirs.length).toBeGreaterThan(0);
    expect(new Set(theirs.map((l) => l.personId))).toEqual(new Set([approvers]));
    await h.approve(kavita, passed!.id, january);
    const again = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    expect(again.lines).toBe(0);
    const runs = await h.as(kavita, (s) => listYearEnds(s));
    expect(runs.map((r) => r.status)).toEqual(['approved', 'approved']);
    const balances = await h.as(sameer, (s) =>
      balancesFor(s, { personId: sameerId, asOf: '2027-01-05' }),
    );
    expect(balances.find((b) => b.code === 'CL')!.balanceMilli).toBe(0);
  });

  it('states each balance over a period, with the lapse on the last day of the year', async () => {
    const [casual] = (
      await h.as(kavita, (s) =>
        periodBalances(s, { personIds: [sameerId], from: '2026-12-01', to: '2026-12-31' }),
      )
    ).filter((row) => row.typeCode === 'CL');
    expect(casual!.lapsedMilli).toBeGreaterThan(0);
    expect(casual!.closingMilli).toBe(0);
    expect(
      casual!.openingMilli +
        casual!.creditedMilli -
        casual!.takenMilli -
        casual!.lapsedMilli -
        casual!.encashedMilli +
        casual!.adjustedMilli,
    ).toBe(casual!.closingMilli);
    // A month with no movement still has a row, opening equal to closing.
    const quiet = await h.as(kavita, (s) =>
      periodBalances(s, { personIds: [lakshmiId], from: '2027-03-01', to: '2027-03-31' }),
    );
    expect(quiet.length).toBeGreaterThan(0);
    for (const row of quiet) {
      expect(row.closingMilli).toBe(row.openingMilli);
      expect([row.creditedMilli, row.takenMilli, row.lapsedMilli, row.encashedMilli]).toEqual([
        0, 0, 0, 0,
      ]);
    }
    expect(quiet.some((row) => row.openingMilli > 0)).toBe(true);
    // An employee sees their own only.
    const theirs = await h.as(sameer, (s) =>
      periodBalances(s, { personIds: [sameerId, lakshmiId], from: '2026-01-01', to: '2026-12-31' }),
    );
    expect(new Set(theirs.map((row) => row.personId))).toEqual(new Set([sameerId]));
  });

  it('makes a second person approve a rule that moves balances or money', async () => {
    const [type] = (await h.as(kavita, (s) => listLeaveTypes(s, { asOf: '2026-11-06' }))).filter(
      (x) => x.code === 'BL',
    );
    const v = type!.version!;
    const change = {
      id: type!.id,
      code: type!.code,
      name: type!.name,
      category: 'bereavement' as const,
      effectiveFrom: '2027-02-01',
      paid: v.paid,
      halfDaysAllowed: v.halfDaysAllowed,
      documentAfterDays: v.documentAfterDays,
      accrues: v.accrues,
      eligibleGender: null,
      eligibleEmploymentTypes: [],
      rules: { yearEnd: { mode: 'lapse' as const } },
    };
    await expect(h.as(kavita, (s) => saveLeaveType(s, change))).rejects.toThrow(
      'errors.leave.rulesNeedApproval',
    );
    const filed = await h.as(kavita, (s) => submitLeaveType(s, change, { now }));
    expect((await h.as(kavita, (s) => listTypeChanges(s))).map((c) => c.typeCode)).toEqual(['BL']);
    await expect(h.approve(kavita, filed.id, now)).rejects.toThrow();
    await h.approve(second, filed.id, now);
    const [after] = (await h.as(kavita, (s) => listLeaveTypes(s, { asOf: '2027-02-01' }))).filter(
      (x) => x.code === 'BL',
    );
    expect(after!.version!.rules).toEqual({ yearEnd: { mode: 'lapse' } });
  });

  it('records a penalty on a day worked, once, never past a day, never for oneself', async () => {
    pin(() => now);
    const penalty = {
      personId: lakshmiId,
      date: '2026-11-05',
      milliDays: 500,
      reason: 'Late beyond the limit',
      ref: 'late:2026-11:1',
    };
    const first = await h.as(kavita, (s) => recordPenaltyLossOfPay(s, penalty, { now }));
    expect(first).toMatchObject({ source: 'penalty', milliDays: 500 });
    const again = await h.as(kavita, (s) => recordPenaltyLossOfPay(s, penalty, { now }));
    expect(again.id).toBe(first.id);
    await expect(
      h.as(kavita, (s) =>
        recordPenaltyLossOfPay(s, { ...penalty, milliDays: 1000, ref: 'late:2026-11:2' }, { now }),
      ),
    ).rejects.toThrow('errors.leave.alreadyLossOfPay');
    await expect(
      h.as(sameer, (s) =>
        recordPenaltyLossOfPay(s, { ...penalty, personId: sameerId, ref: 'x' }, { now }),
      ),
    ).rejects.toThrow();
    await h.as(kavita, (s) =>
      reverseLossOfPay(s, { entryId: first.id, reason: 'Recorded in error' }, { now }),
    );
    const register = await h.as(kavita, (s) =>
      lossOfPayRegister(s, { from: '2026-11-01', to: '2026-11-30', personId: lakshmiId }),
    );
    expect(register.map((r) => r.kind).sort()).toEqual(['entry', 'reversal']);
  });

  /** Sends a waiting decision back to its sender, who sends it again unchanged. */
  const sendBackAndResubmit = async (maker: Actor, entityId: string, at: Date) => {
    const approval = await h.approvalOf(entityId);
    await h.as(second, (s) =>
      sendBackRequest(s, approval.id, { comment: 'Check the figure.' }, { now: at }),
    );
    await h.as(maker, (s) => resubmitRequest(s, approval.id, {}, { now: at }));
  };
  /** Moves a login to another person record (one login, one person). */
  const relink = async (userId: string, personId: string) => {
    await t.client.db.update(people).set({ userId: null }).where(eq(people.userId, userId));
    await t.client.db.update(people).set({ userId }).where(eq(people.id, personId));
  };
  /** HR records a posting and a second person approves it. */
  const post = async (personId: string, fromDate: string, at: Date) => {
    const places = await t.client.db.select().from(locations).where(eq(locations.orgId, t.orgId));
    const posting = await h.as(kavita, (s) =>
      savePosting(
        s,
        {
          personId,
          siteLocationId: places[1]!.id,
          baseLocationId: places[0]!.id,
          fromDate,
          toDate: null,
          reason: 'Posted before the record was kept here.',
        },
        { now: at },
      ),
    );
    await h.approve(second, posting.id, at);
  };
  const typeInput = async (code: string, rules: TypeRules, from: string) => {
    const [type] = (await h.as(kavita, (s) => listLeaveTypes(s, { asOf: from }))).filter(
      (x) => x.code === code,
    );
    const v = type!.version!;
    return {
      id: type!.id,
      code: type!.code,
      name: type!.name,
      category: type!.category as 'custom',
      effectiveFrom: from,
      paid: v.paid,
      halfDaysAllowed: v.halfDaysAllowed,
      documentAfterDays: v.documentAfterDays,
      accrues: v.accrues,
      eligibleGender: v.eligibleGender as 'female' | 'male' | null,
      eligibleEmploymentTypes: [],
      rules,
    };
  };
  const seedRules = async (code: string, rules: TypeRules, from: string) => {
    const input = await typeInput(code, rules, from);
    await withScope(t.client.db, systemActor(t.orgId), (s) => saveLeaveType(s, input));
  };

  it('asks a document once the days of joined requests add up', async () => {
    pin(() => now);
    await seedRules('SL', { certificateAcrossRequests: true }, '2026-03-01');
    expect((await apply('SL', '2026-12-07', '2026-12-08')).documentRequired).toBe(false);
    expect((await apply('SL', '2026-12-09')).documentRequired).toBe(true);
  });

  it('takes the maternity notice from the statutory pack', async () => {
    await seedRules('ML', { statutory: 'maternity' }, '2026-03-01');
    const input = await application('ML', '2026-11-16', '2026-11-20');
    const result = await h.as(lakshmi, (s) =>
      previewLeave(s, { ...input, caseCode: 'birth', eventDate: '2026-12-01' }, { now }),
    );
    expect(
      result.problems.find((p) => p.code === 'errors.leave.shortNotice')?.params,
    ).toMatchObject({ amount: 56 });
  });

  it('decides a leave request that was sent back and resubmitted', async () => {
    pin(() => now);
    const row = await apply('EL', '2026-12-28');
    const manager = await t.actor('manager');
    const approval = await h.approvalOf(row.id);
    await h.as(manager, (s) =>
      sendBackRequest(s, approval.id, { comment: 'Which site?' }, { now }),
    );
    await h.as(sameer, (s) => resubmitRequest(s, approval.id, {}, { now }));
    await h.approve(manager, row.id, now);
    const done = await h.as(sameer, (s) => listLeaveRequests(s, { personId: sameerId }));
    expect(done.find((r) => r.id === row.id)!.status).toBe('approved');
  });

  const sendBackByManager = async (entityId: string) => {
    const manager = await t.actor('manager');
    const approval = await h.approvalOf(entityId);
    await h.as(manager, (s) =>
      sendBackRequest(s, approval.id, { comment: 'Please look again.' }, { now }),
    );
    return approval;
  };
  const earnedWaiting = async () =>
    (await h.as(sameer, (s) => balancesFor(s, { personId: sameerId, asOf: '2027-01-05' }))).find(
      (b) => b.code === 'EL',
    )!.pendingMilli;

  it('keeps the days of a sent-back request held, so no day is ever taken twice', async () => {
    pin(() => now);
    const before = await h.balanceOf(sameerId, 'EL');
    const row = await apply('EL', '2027-01-19');
    const approval = await sendBackByManager(row.id);
    expect(await earnedWaiting()).toBe(1000);
    // The same day again, and a type that may not be joined to it.
    await expect(apply('EL', '2027-01-19')).rejects.toThrow('errors.leave.overlap');
    expect((await preview('CL', '2027-01-20')).problems.map((p) => p.code)).toContain(
      'errors.leave.joinedType',
    );
    await h.as(sameer, (s) => resubmitRequest(s, approval.id, {}, { now }));
    await h.approve(await t.actor('manager'), row.id, now);
    expect(await h.balanceOf(sameerId, 'EL')).toBe(before - 1000);
  });

  it('checks a resubmitted request as a new one', async () => {
    pin(() => now);
    const row = await apply('EL', '2027-01-26');
    const approval = await sendBackByManager(row.id);
    // Two days before the leave, the notice the rule asks for can no longer be given.
    const late = ist('2027-01-24', '10:00');
    pin(() => late);
    await expect(
      h.as(sameer, (s) => resubmitRequest(s, approval.id, {}, { now: late })),
    ).rejects.toThrow('errors.leave.shortNotice');
    expect((await h.approvalOf(row.id)).status).toBe('sent_back');
    await h.as(sameer, (s) => cancelLeave(s, { requestId: row.id }, { now: late }));
    expect(await earnedWaiting()).toBe(0);
    pin(() => now);
  });

  it('decides an early end that was sent back and resubmitted', async () => {
    pin(() => now);
    const manager = await t.actor('manager');
    const row = await apply('EL', '2026-12-29', '2026-12-30');
    await h.approve(manager, row.id, now);
    const later = ist('2026-12-29', '10:00');
    pin(() => later);
    const early = await h.as(sameer, (s) =>
      requestEarlyEnd(
        s,
        { requestId: row.id, cancelFrom: '2026-12-30', reason: 'Back sooner than planned' },
        { now: later },
      ),
    );
    const approval = await h.approvalOf(early.id);
    await h.as(manager, (s) =>
      sendBackRequest(s, approval.id, { comment: 'Which day?' }, { now: later }),
    );
    // While it is sent back it is still the one that waits: a second is refused.
    await expect(
      h.as(sameer, (s) =>
        requestEarlyEnd(
          s,
          { requestId: row.id, cancelFrom: '2026-12-30', reason: 'Asking a second time' },
          { now: later },
        ),
      ),
    ).rejects.toThrow('errors.leave.earlyEndWaiting');
    await h.as(sameer, (s) => resubmitRequest(s, approval.id, {}, { now: later }));
    await h.approve(manager, early.id, later);
    const done = await h.as(sameer, (s) => listLeaveRequests(s, { personId: sameerId }));
    expect(done.find((r) => r.id === row.id)!.effectiveTo).toBe('2026-12-29');
    pin(() => now);
  });

  it('decides a balance adjustment that was sent back and resubmitted', async () => {
    // In the new leave year: the story has already closed 2026 by here.
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    const before = await h.balanceOf(lakshmiId, 'CL');
    const leaveTypeId = await h.typeId('CL');
    const asked = await h.as(kavita, (s) =>
      requestAdjustment(
        s,
        { personId: lakshmiId, leaveTypeId, milliDays: 1000, reason: 'Correction of a credit' },
        { now: january },
      ),
    );
    const approval = await h.approvalOf(asked.id);
    await h.as(second, (s) =>
      sendBackRequest(s, approval.id, { comment: 'Which month?' }, { now: january }),
    );
    await h.as(kavita, (s) => resubmitRequest(s, approval.id, {}, { now: january }));
    await h.approve(second, asked.id, january);
    expect(await h.balanceOf(lakshmiId, 'CL')).toBe(before + 1000);
    pin(() => now);
  });

  it('takes leave without pay through two approvals once paid leave is used up', async () => {
    await seedRules('LOP', { twoApprovals: true }, '2026-03-01');
    const row = await apply('LOP', '2026-12-21');
    const manager = await t.actor('manager');
    await h.approve(manager, row.id, now);
    const waiting = await h.as(sameer, (s) => listLeaveRequests(s, { personId: sameerId }));
    expect(waiting.find((r) => r.id === row.id)!.status).toBe('pending');
    await h.approve(second, row.id, now);
    const done = await h.as(sameer, (s) => listLeaveRequests(s, { personId: sameerId }));
    expect(done.find((r) => r.id === row.id)!.status).toBe('approved');
  });

  it('credits a rotation block once for a cycle of a recorded posting', async () => {
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      saveLeaveType(s, {
        code: 'RT',
        name: 'Site rotation leave',
        category: 'rotation',
        effectiveFrom: '2026-01-01',
        paid: true,
        halfDaysAllowed: false,
        documentAfterDays: null,
        accrues: false,
        eligibleGender: null,
        eligibleEmploymentTypes: [],
        rules: { rotation: { distanceKm: 100, daysAtSite: 30, leaveDays: 4, count: 'calendar' } },
      }),
    );
    await post(lakshmiId, '2026-09-28', now);
    expect((await h.as(kavita, (s) => runRotationGrants(s, { now }))).granted).toBe(1);
    expect((await h.as(kavita, (s) => runRotationGrants(s, { now }))).granted).toBe(0);
    expect(await h.balanceOf(lakshmiId, 'RT')).toBe(4000);
  });

  it('holds what the year end pays out until a run pays it', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    registerEncashmentValuer(async () => ({ amount: 10_000n, versionIds: [] }));
    await t.client.db.insert(payrollAdjustmentTypes).values({
      orgId: t.orgId,
      key: 'leave_paid',
      label: 'Leave paid',
      kind: 'earning',
      category: 'other_excluded',
    });
    // Leave by the year: a type of its own, so no earlier year end has closed it.
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      saveLeaveType(s, {
        code: 'YE',
        name: 'Year-end leave',
        category: 'custom',
        effectiveFrom: '2026-01-01',
        paid: true,
        halfDaysAllowed: false,
        documentAfterDays: null,
        accrues: false,
        eligibleGender: null,
        eligibleEmploymentTypes: [],
        rules: {
          yearEnd: { mode: 'carry', capDays: 2, excess: 'encash' },
          payComponent: 'leave_paid',
        },
      }),
    );
    await t.client.db.insert(leaveLedgerEntries).values({
      orgId: t.orgId,
      personId: sameerId,
      leaveTypeId: await h.typeId('YE'),
      kind: 'adjustment',
      milliDays: 5000,
      effectiveOn: '2026-06-01',
      sourceType: 'adjustment',
      idempotencyKey: 'rules-test:year-end',
    });
    const proposal = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    await h.as(kavita, (s) => submitYearEnd(s, proposal.runId!, { now: january }));
    await h.approve(second, proposal.runId!, january);
    const held = await h.as(kavita, (s) => listEncashments(s));
    expect(held.filter((e) => e.source === 'year_end')).toMatchObject([
      { personId: sameerId, milliDays: 3000, status: 'approved' },
    ]);
    const trail = await t.client.db
      .select({ id: auditLog.entityId })
      .from(auditLog)
      .where(eq(auditLog.action, 'leave.encashment.create'));
    expect(trail.length).toBeGreaterThan(0);
    // Nothing has left the balance: the run that pays it will take it.
    expect(await h.balanceOf(sameerId, 'YE')).toBe(5000);
    registerEncashmentValuer(null);
  });

  it('counts a day towards rotation leave once, however the record or the rule changes', async () => {
    pin(() => now);
    // A shorter block in the rule: the days that earned the first block earn nothing again.
    await seedRules(
      'RT',
      { rotation: { distanceKm: 100, daysAtSite: 15, leaveDays: 4, count: 'calendar' } },
      '2026-11-01',
    );
    await h.as(kavita, (s) => runRotationGrants(s, { now }));
    expect(await h.balanceOf(lakshmiId, 'RT')).toBe(4000);

    // Counted by attendance: a day of absence put right afterwards moves no day into a second block.
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      saveLeaveType(s, {
        code: 'RA',
        name: 'Attended rotation leave',
        category: 'rotation',
        effectiveFrom: '2026-01-01',
        paid: true,
        halfDaysAllowed: false,
        documentAfterDays: null,
        accrues: false,
        eligibleGender: null,
        eligibleEmploymentTypes: [],
        rules: { rotation: { distanceKm: 100, daysAtSite: 10, leaveDays: 2, count: 'attended' } },
      }),
    );
    const later = ist('2026-11-02', '10:00');
    pin(() => later);
    await post(sameerId, '2026-10-20', later);
    await h.as(kavita, (s) =>
      recomputeDays(s, { personIds: [sameerId], from: '2026-10-20', to: '2026-11-01', now: later }),
    );
    const mark = (date: string, status: string) =>
      t.client.db
        .update(attendanceDailyRecords)
        .set({ status })
        .where(
          and(
            eq(attendanceDailyRecords.personId, sameerId),
            eq(attendanceDailyRecords.workDate, date),
          ),
        );
    for (let day = 20; day <= 31; day += 1) await mark(`2026-10-${day}`, 'present');
    await mark('2026-11-01', 'present');
    await mark('2026-10-22', 'absent');
    await h.as(kavita, (s) => runRotationGrants(s, { now: later }));
    expect(await h.balanceOf(sameerId, 'RA')).toBe(2000);
    await mark('2026-10-22', 'present');
    await h.as(kavita, (s) => runRotationGrants(s, { now: later }));
    expect(await h.balanceOf(sameerId, 'RA')).toBe(2000);
    pin(() => now);
  });

  it('earns nothing from a posting until a second person approves it, never one’s own', async () => {
    pin(() => now);
    const [other] = await t.client.db
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.orgId, t.orgId),
          isNull(people.userId),
          // Not the one who left in June.
          ne(people.id, t.id('person:POS-0006')),
        ),
      )
      .limit(1);
    const places = await t.client.db.select().from(locations).where(eq(locations.orgId, t.orgId));
    const posting = (personId: string, reason: string | null) => ({
      personId,
      siteLocationId: places[1]!.id,
      baseLocationId: places[0]!.id,
      fromDate: '2026-09-01',
      toDate: null,
      reason,
    });
    const file = (input: ReturnType<typeof posting>) =>
      h.as(kavita, (s) => savePosting(s, input, { now }));
    await expect(file(posting(other!.id, null))).rejects.toThrow('errors.leave.postingReason');
    await expect(
      file(posting(await personOf(kavita), 'Recorded late on purpose.')),
    ).rejects.toThrow('errors.leave.ownPosting');
    const filed = await file(posting(other!.id, 'Posted before the record was kept here.'));
    const earned = () => h.balanceOf(other!.id, 'RT');
    await h.as(kavita, (s) => runRotationGrants(s, { now }));
    expect(await earned()).toBe(0);
    await expect(h.approve(kavita, filed.id, now)).rejects.toThrow();
    // Sent back and resubmitted, it is still decided.
    await sendBackAndResubmit(kavita, filed.id, now);
    await h.approve(second, filed.id, now);
    await h.as(kavita, (s) => runRotationGrants(s, { now }));
    expect(await earned()).toBeGreaterThan(0);
    // A setting lets a few days pass without a reason.
    await h.as(kavita, (s) => saveLeaveSettings(s, { postingBackdateDays: 90 }));
    expect((await h.as(kavita, (s) => readLeaveSettings(s))).postingBackdateDays).toBe(90);
  });

  it('changes the leave year only from a year not begun, with a second approver', async () => {
    pin(() => now);
    await expect(
      h.as(kavita, (s) =>
        proposeLeaveYearStart(s, { startMonth: 4, effectiveFrom: '2026-04-01' }, { now }),
      ),
    ).rejects.toThrow('errors.leave.yearAlreadyBegun');
    const change = await h.as(kavita, (s) =>
      proposeLeaveYearStart(s, { startMonth: 4, effectiveFrom: '2027-04-01' }, { now }),
    );
    expect((await h.as(kavita, (s) => readLeaveSettings(s))).yearStarts).toEqual([]);
    await expect(h.approve(kavita, change.id, now)).rejects.toThrow();
    await h.approve(second, change.id, now);
    expect((await h.as(kavita, (s) => readLeaveSettings(s))).yearStarts).toEqual([
      { from: '2027-04-01', month: 4 },
    ]);
  });

  it('never pays on request the days the year end is about to lapse, however often asked', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    registerEncashmentValuer(async () => ({ amount: 10_000n, versionIds: [] }));
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      saveLeaveType(s, {
        code: 'YL',
        name: 'Lapsing leave',
        category: 'custom',
        effectiveFrom: '2026-01-01',
        paid: true,
        halfDaysAllowed: false,
        documentAfterDays: null,
        accrues: false,
        eligibleGender: null,
        eligibleEmploymentTypes: [],
        rules: {
          yearEnd: { mode: 'lapse' },
          encashment: { onRequest: true, maxDaysPerYear: 8, keepDays: 0 },
          payComponent: 'leave_paid',
        },
      }),
    );
    const typeId = await h.typeId('YL');
    // Ten days left of the old year, two earned in the new one.
    await t.client.db.insert(leaveLedgerEntries).values(
      [
        { milliDays: 10_000, effectiveOn: '2026-06-01', idempotencyKey: 'rules-test:old' },
        { milliDays: 2000, effectiveOn: '2027-01-01', idempotencyKey: 'rules-test:new' },
      ].map((entry) => ({
        ...entry,
        orgId: t.orgId,
        personId: sameerId,
        leaveTypeId: typeId,
        kind: 'adjustment',
        sourceType: 'adjustment',
      })),
    );
    const offered = async () =>
      (await h.as(sameer, (s) => myEncashOptions(s, { now: january }))).find(
        (o) => o.leaveTypeId === typeId,
      )!.encashableMilli;
    const ask = (milliDays: number) =>
      h.as(sameer, (s) =>
        requestEncashment(s, { leaveTypeId: typeId, milliDays }, { now: january }),
      );
    expect(await offered()).toBe(2000);
    const asked = await ask(2000);
    expect(await offered()).toBe(0);
    await expect(ask(500)).rejects.toThrow('errors.leave.encashTooMany');
    await h.approve(second, asked.id, january);
    expect(await offered()).toBe(0);
    // The year end still lapses all ten.
    await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    const [line] = await t.client.db
      .select()
      .from(leaveYearEndLines)
      .where(eq(leaveYearEndLines.leaveTypeId, typeId));
    expect(line).toMatchObject({ closingMilli: 10_000, lapseMilli: 10_000 });
    registerEncashmentValuer(null);
  });

  it('lets nobody approve the year end of their own balance, and two people close it', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    const [mine, theirs] = await t.client.db
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.orgId, t.orgId),
          isNull(people.userId),
          ne(people.id, t.id('person:POS-0006')),
        ),
      )
      .limit(2);
    const were = [await personOf(kavita), await personOf(second)] as const;
    await relink(kavita.userId!, mine!.id);
    await relink(second.userId!, theirs!.id);
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      saveLeaveType(s, {
        code: 'YO',
        name: 'Own-line leave',
        category: 'custom',
        effectiveFrom: '2026-01-01',
        paid: true,
        halfDaysAllowed: false,
        documentAfterDays: null,
        accrues: false,
        eligibleGender: null,
        eligibleEmploymentTypes: [],
        rules: { yearEnd: { mode: 'lapse' } },
      }),
    );
    const typeId = await h.typeId('YO');
    await t.client.db.insert(leaveLedgerEntries).values(
      [mine!.id, theirs!.id].map((personId) => ({
        orgId: t.orgId,
        personId,
        leaveTypeId: typeId,
        kind: 'adjustment',
        milliDays: 3000,
        effectiveOn: '2026-06-01',
        sourceType: 'adjustment',
        idempotencyKey: `rules-test:own:${personId}`,
      })),
    );
    const linesOf = async (runId: string) =>
      (
        await t.client.db
          .select()
          .from(leaveYearEndLines)
          .where(and(eq(leaveYearEndLines.runId, runId), eq(leaveYearEndLines.leaveTypeId, typeId)))
      )
        .map((l) => l.personId)
        .sort();
    // Each may prepare and send a run holding their own balance.
    const proposal = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    expect(await linesOf(proposal.runId!)).toEqual([mine!.id, theirs!.id].sort());
    await h.as(kavita, (s) => submitYearEnd(s, proposal.runId!, { now: january }));
    await expect(h.approve(kavita, proposal.runId!, january)).rejects.toThrow();
    await h.approve(second, proposal.runId!, january);
    // The sender's balance is closed by the other person; the approver's is not.
    expect(await h.balanceOf(mine!.id, 'YO')).toBe(0);
    expect(await h.balanceOf(theirs!.id, 'YO')).toBe(3000);
    // It goes on as a run of its own, sent in their name, which the other approves.
    const [passed] = await t.client.db
      .select({ id: leaveYearEndRuns.id })
      .from(leaveYearEndRuns)
      .where(eq(leaveYearEndRuns.status, 'pending'));
    expect(await linesOf(passed!.id)).toEqual([theirs!.id]);
    await expect(h.approve(second, passed!.id, january)).rejects.toThrow();
    await h.approve(kavita, passed!.id, january);
    expect(await h.balanceOf(theirs!.id, 'YO')).toBe(0);
    await relink(kavita.userId!, were[0]);
    await relink(second.userId!, were[1]);
  });

  /** The status on the record itself, read past every scope. */
  const statusOf = async (table: 'run' | 'encashment' | 'change' | 'start', id: string) => {
    const name = {
      run: 'leave_year_end_runs',
      encashment: 'leave_encashments',
      change: 'leave_type_changes',
      start: 'leave_year_starts',
    }[table];
    const found = await t.client.pool.query(`select status from ${name} where id = $1`, [id]);
    return (found.rows[0] as { status: string }).status;
  };

  it('decides what was sent back and resubmitted', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    // A change to a type's rules.
    const rules = await typeInput(
      'BL',
      { yearEnd: { mode: 'carry', capDays: 1, excess: 'lapse' } },
      '2028-01-01',
    );
    const change = await h.as(kavita, (s) => submitLeaveType(s, rules, { now: january }));
    await sendBackAndResubmit(kavita, change.id, january);
    await h.approve(second, change.id, january);
    expect(await statusOf('change', change.id)).toBe('approved');
    // A change of the leave year.
    const start = await h.as(kavita, (s) =>
      proposeLeaveYearStart(s, { startMonth: 7, effectiveFrom: '2029-07-01' }, { now: january }),
    );
    await sendBackAndResubmit(kavita, start.id, january);
    await h.approve(second, start.id, january);
    expect(await statusOf('start', start.id)).toBe('approved');
    // Leave paid instead of taken.
    registerEncashmentValuer(async () => ({ amount: 10_000n, versionIds: [] }));
    const typeId = await h.typeId('YL');
    await t.client.db.insert(leaveLedgerEntries).values({
      orgId: t.orgId,
      personId: sameerId,
      leaveTypeId: typeId,
      kind: 'adjustment',
      milliDays: 1000,
      effectiveOn: '2027-01-02',
      sourceType: 'adjustment',
      idempotencyKey: 'rules-test:resubmit',
    });
    const asked = await h.as(sameer, (s) =>
      requestEncashment(s, { leaveTypeId: typeId, milliDays: 1000 }, { now: january }),
    );
    await sendBackAndResubmit(sameer, asked.id, january);
    await h.approve(second, asked.id, january);
    expect(await statusOf('encashment', asked.id)).toBe('approved');
    registerEncashmentValuer(null);
    // The year end, with a balance not closed yet.
    await t.client.db.insert(leaveLedgerEntries).values({
      orgId: t.orgId,
      personId: lakshmiId,
      leaveTypeId: await h.typeId('YO'),
      kind: 'adjustment',
      milliDays: 1000,
      effectiveOn: '2026-06-01',
      sourceType: 'adjustment',
      idempotencyKey: 'rules-test:resubmit-year-end',
    });
    const proposal = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    await h.as(kavita, (s) => submitYearEnd(s, proposal.runId!, { now: january }));
    await sendBackAndResubmit(kavita, proposal.runId!, january);
    const listed = await h.as(kavita, (s) => listYearEnds(s));
    expect(listed.find((r) => r.id === proposal.runId)!.status).toBe('pending');
    // Resubmitted, preparing again leaves it where it is.
    expect((await h.as(kavita, (s) => proposeYearEnd(s, { now: january }))).runId).toBe(
      proposal.runId,
    );
    await h.approve(second, proposal.runId!, january);
    expect(await statusOf('run', proposal.runId!)).toBe('approved');
  });

  it('replaces a year end sent back to whoever prepares it again', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    await t.client.db.insert(leaveLedgerEntries).values({
      orgId: t.orgId,
      personId: lakshmiId,
      leaveTypeId: await h.typeId('YL'),
      kind: 'adjustment',
      milliDays: 2000,
      effectiveOn: '2026-06-01',
      sourceType: 'adjustment',
      idempotencyKey: 'rules-test:replace',
    });
    const first = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    await h.as(kavita, (s) => submitYearEnd(s, first.runId!, { now: january }));
    const approval = await h.approvalOf(first.runId!);
    await h.as(second, (s) =>
      sendBackRequest(s, approval.id, { comment: 'Again, please.' }, { now: january }),
    );
    const next = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    expect(next.runId).not.toBe(first.runId);
    expect(await statusOf('run', first.runId!)).toBe('withdrawn');
  });

  it('states a transferred person’s whole balance to whoever may see the person', async () => {
    const all = await h.as(kavita, (s) =>
      periodBalances(s, { personIds: [sameerId], from: '2026-01-01', to: '2027-03-31' }),
    );
    const [seat] = await t.client.db
      .select({ departmentId: leaveLedgerEntries.departmentId })
      .from(leaveLedgerEntries)
      .where(eq(leaveLedgerEntries.personId, sameerId))
      .limit(1);
    const reader = await addEmployeeLogin(t, {
      name: 'Department Demo-Reader',
      personId: (
        await t.client.db
          .select({ id: people.id })
          .from(people)
          .where(and(eq(people.orgId, t.orgId), isNull(people.userId)))
          .limit(1)
      )[0]!.id,
      roleKey: 'hr_executive',
    });
    await t.client.db
      .update(roleAssignments)
      .set({ scopeType: 'department', scopeRef: seat!.departmentId })
      .where(eq(roleAssignments.userId, reader.userId!));
    // Entries stamped with the unit they belonged to before.
    await t.client.db.insert(leaveLedgerEntries).values({
      orgId: t.orgId,
      personId: sameerId,
      leaveTypeId: await h.typeId('CL'),
      kind: 'adjustment',
      milliDays: 1000,
      effectiveOn: '2026-05-01',
      sourceType: 'adjustment',
      idempotencyKey: 'rules-test:transfer',
      departmentId: randomUUID(),
    });
    const scoped = await h.as(
      await loadActor(t.client.db, { orgId: t.orgId, userId: reader.userId! }),
      (s) => periodBalances(s, { personIds: [sameerId], from: '2026-01-01', to: '2027-03-31' }),
    );
    const casual = (rows: typeof all) => rows.find((r) => r.typeCode === 'CL')!.closingMilli;
    expect(casual(scoped)).toBe(casual(all) + 1000);
    expect(scoped).toHaveLength(all.length);
  });

  it('never takes more than a day of pay for a date, and keeps a penalty when leave goes', async () => {
    pin(() => now);
    const [request] = await h.as(sameer, (s) => listLeaveRequests(s, { personId: sameerId }));
    const penalty = (date: string, milliDays: number, ref: string) =>
      h.as(kavita, (s) =>
        recordPenaltyLossOfPay(
          s,
          { personId: sameerId, date, milliDays, reason: 'Late beyond the limit', ref },
          { now },
        ),
      );
    const unpaid = (...dates: string[]) =>
      withScope(t.client.db, systemActor(t.orgId), (s) =>
        recordLeaveLossOfPay(
          s,
          {
            id: request!.id,
            personId: sameerId,
            breakdown: dates.map((date) => ({ date, milliDays: 1000 })),
            legalEntityId: null,
            departmentId: null,
          },
          null,
        ),
      );
    const of = async (date: string) => {
      const rows = (
        await h.as(kavita, (s) =>
          lossOfPayRegister(s, { from: '2026-11-01', to: '2026-11-30', personId: sameerId }),
        )
      ).filter((r) => r.workDate === date);
      const total = (source: string) =>
        rows
          .filter((r) => r.source === source)
          .reduce((sum, r) => sum + (r.kind === 'entry' ? r.milliDays : -r.milliDays), 0);
      return { penalty: total('penalty'), unpaid: total('unpaid_leave') };
    };
    // A penalty first: the unpaid leave only tops the date up to one day.
    await penalty('2026-11-03', 500, 'lop:order:1');
    await penalty('2026-11-04', 1000, 'lop:order:2');
    await unpaid('2026-11-03', '2026-11-04');
    expect(await of('2026-11-03')).toEqual({ penalty: 500, unpaid: 500 });
    expect(await of('2026-11-04')).toEqual({ penalty: 1000, unpaid: 0 });
    // The leave is cancelled: its part goes, the penalties stay as they were.
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      reverseRequestLossOfPay(s, {
        requestId: request!.id,
        fromDate: '2026-11-01',
        effectiveOn: '2026-11-06',
        createdBy: null,
        reason: 'Leave cancelled',
      }),
    );
    expect(await of('2026-11-03')).toEqual({ penalty: 500, unpaid: 0 });
    expect(await of('2026-11-04')).toEqual({ penalty: 1000, unpaid: 0 });
    // Unpaid leave first: a penalty on the full day is refused.
    await unpaid('2026-11-02');
    await expect(penalty('2026-11-02', 500, 'lop:order:3')).rejects.toThrow(
      'errors.leave.alreadyLossOfPay',
    );
    expect(await of('2026-11-02')).toEqual({ penalty: 0, unpaid: 1000 });
    // A repeat of the same leave adds nothing.
    await unpaid('2026-11-02');
    expect(await of('2026-11-02')).toEqual({ penalty: 0, unpaid: 1000 });
  });

  it('does not send anyone to leave they cannot take before unpaid leave', async () => {
    pin(() => now);
    registerEncashmentValuer(async () => ({ amount: 10_000n, versionIds: [] }));
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      saveLeaveType(s, {
        code: 'XA',
        name: 'Held leave',
        category: 'custom',
        effectiveFrom: '2026-01-01',
        paid: true,
        halfDaysAllowed: false,
        documentAfterDays: null,
        accrues: false,
        eligibleGender: null,
        eligibleEmploymentTypes: [],
        rules: {
          encashment: { onRequest: true, maxDaysPerYear: 8, keepDays: 0 },
          payComponent: 'leave_paid',
        },
      }),
    );
    const typeId = await h.typeId('XA');
    await t.client.db.insert(leaveLedgerEntries).values({
      orgId: t.orgId,
      personId: sameerId,
      leaveTypeId: typeId,
      kind: 'adjustment',
      milliDays: 2000,
      effectiveOn: '2026-06-01',
      sourceType: 'adjustment',
      idempotencyKey: 'rules-test:held',
    });
    await seedRules('LOP', { afterExhausted: ['XA'] }, '2026-04-01');
    const problems = async () => (await preview('LOP', '2026-12-01')).problems.map((p) => p.code);
    expect(await problems()).toContain('errors.leave.exhaustFirst');
    await h.as(sameer, (s) =>
      requestEncashment(s, { leaveTypeId: typeId, milliDays: 2000 }, { now }),
    );
    expect(await problems()).not.toContain('errors.leave.exhaustFirst');
    registerEncashmentValuer(null);
  });

  it('lets one nightly part fail without undoing or hiding the others', async () => {
    pin(() => now);
    const posted = new Set(
      (await t.client.db.select({ id: leaveRotationPostings.personId }).from(leaveRotationPostings))
        .map((x) => x.id)
        .concat(t.id('person:POS-0006')),
    );
    const person = (
      await t.client.db
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.orgId, t.orgId), isNull(people.userId)))
    ).find((x) => !posted.has(x.id))!;
    await post(person.id, '2026-09-01', now);
    await h.as(kavita, async (s) => {
      await saveLeaveSettings(s, { absenceAlertDays: 3 });
      await recomputeDays(s, {
        personIds: [person.id],
        from: '2026-10-26',
        to: '2026-10-30',
        now,
      });
    });
    // The database refuses the rotation credit for the length of this run.
    await t.client.pool.query(`
      create function test_refuse_rotation() returns trigger language plpgsql as
        $$ begin raise exception 'refused by the test'; end $$;
      create trigger test_refuse_rotation before insert on leave_ledger_entries
        for each row when (new.source_type = 'rotation') execute function test_refuse_rotation();
    `);
    try {
      const result = await runLeaveRulesJob(t.client.db, { now });
      expect(result.errors).toBe(1);
      expect(result.failed).toMatchObject([{ orgId: t.orgId, part: 'rotation' }]);
      expect(result.alerts).toBeGreaterThan(0);
    } finally {
      await t.client.pool.query(`
        drop trigger test_refuse_rotation on leave_ledger_entries;
        drop function test_refuse_rotation();
      `);
    }
    expect((await runLeaveRulesJob(t.client.db, { now })).errors).toBe(0);
    expect(await h.balanceOf(person.id, 'RT')).toBeGreaterThan(0);
  });

  const yearEndType = async (code: string, rules: TypeRules) => {
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      saveLeaveType(s, {
        code,
        name: `Year-end ${code}`,
        category: 'custom',
        effectiveFrom: '2026-01-01',
        paid: true,
        halfDaysAllowed: false,
        documentAfterDays: null,
        accrues: false,
        eligibleGender: null,
        eligibleEmploymentTypes: [],
        rules,
      }),
    );
    return h.typeId(code);
  };
  const entry = (
    personId: string,
    leaveTypeId: string,
    milliDays: number,
    effectiveOn: string,
    kind: 'adjustment' | 'debit' = 'adjustment',
  ) =>
    t.client.db.insert(leaveLedgerEntries).values({
      orgId: t.orgId,
      personId,
      leaveTypeId,
      kind,
      milliDays,
      effectiveOn,
      sourceType: kind === 'debit' ? 'request' : 'adjustment',
      sourceId: randomUUID(),
      idempotencyKey: `rules-test:${randomUUID()}`,
    });
  const heldOf = async (personId: string, leaveTypeId: string) =>
    (
      await t.client.db
        .select()
        .from(leaveEncashments)
        .where(
          and(
            eq(leaveEncashments.personId, personId),
            eq(leaveEncashments.leaveTypeId, leaveTypeId),
          ),
        )
    ).reduce((sum, r) => sum + r.milliDays, 0);

  /*
   * The old year closes with 10 days, 2 are newly earned in January, and the year end is approved
   * after the January leave. One person takes that leave, the other does not.
   */
  it.each([
    { code: 'TA', rule: { mode: 'lapse' }, most: 2000, carry: 0, lapse: 10000, paid: 0 },
    {
      code: 'TB',
      rule: { mode: 'carry', capDays: 5, excess: 'lapse' },
      most: 7000,
      carry: 5000,
      lapse: 5000,
      paid: 0,
    },
    {
      code: 'TC',
      rule: { mode: 'carry', capDays: 5, excess: 'encash' },
      most: 7000,
      carry: 5000,
      lapse: 0,
      paid: 5000,
    },
  ] as const)(
    'closes $code from the old year’s position, with and without January leave',
    async ({ code, rule, most, carry, lapse, paid }) => {
      const january = ist('2027-01-05', '10:00');
      pin(() => january);
      registerEncashmentValuer(async () => ({ amount: 10_000n, versionIds: [] }));
      const typeId = await yearEndType(code, { yearEnd: rule, payComponent: 'leave_paid' });
      for (const personId of [sameerId, lakshmiId]) {
        await entry(personId, typeId, 10_000, '2026-06-01');
        await entry(personId, typeId, 2000, '2027-01-01');
        const toCome = await h.as(kavita, (s) =>
          unclosedYearEndMilli(s, {
            personId,
            leaveTypeId: typeId,
            capMilli: 0,
            from: '2027-01-05',
          }),
        );
        expect((await h.balanceOf(personId, code)) - toCome).toBe(most);
      }
      // One of them takes all that could be booked.
      await entry(sameerId, typeId, -most, '2027-01-04', 'debit');
      const proposal = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
      const lines = await t.client.db
        .select()
        .from(leaveYearEndLines)
        .where(eq(leaveYearEndLines.leaveTypeId, typeId));
      expect(lines).toHaveLength(2);
      for (const line of lines) {
        expect(line).toMatchObject({
          closingMilli: 10_000,
          carryMilli: carry,
          lapseMilli: lapse,
          encashMilli: paid,
        });
      }
      await h.as(kavita, (s) => submitYearEnd(s, proposal.runId!, { now: january }));
      await h.approve(second, proposal.runId!, january);
      // Days to be paid stay in the balance, held, until a run pays them.
      expect(await h.balanceOf(lakshmiId, code)).toBe(12_000 - lapse);
      expect(await h.balanceOf(sameerId, code)).toBe(12_000 - most - lapse);
      expect(await heldOf(lakshmiId, typeId)).toBe(paid);
      expect(await heldOf(sameerId, typeId)).toBe(paid);
      registerEncashmentValuer(null);
    },
  );

  it('counts a correction of last year where the year end of that year sees it', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    const typeId = await yearEndType('TD', { yearEnd: { mode: 'lapse' } });
    await entry(lakshmiId, typeId, 10_000, '2026-06-01');
    await entry(lakshmiId, typeId, 2000, '2027-01-01');
    const correct = () =>
      h.as(kavita, (s) =>
        requestAdjustment(
          s,
          {
            personId: lakshmiId,
            leaveTypeId: typeId,
            milliDays: -4000,
            reason: 'Taken last year and not recorded',
            leaveYear: 'previous',
          },
          { now: january },
        ),
      );
    const asked = await correct();
    await h.approve(second, asked.id, january);
    const proposal = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    const [line] = await t.client.db
      .select()
      .from(leaveYearEndLines)
      .where(eq(leaveYearEndLines.leaveTypeId, typeId));
    expect(line).toMatchObject({ closingMilli: 6000, lapseMilli: 6000 });
    await h.as(kavita, (s) => submitYearEnd(s, proposal.runId!, { now: january }));
    await h.approve(second, proposal.runId!, january);
    // The two newly earned days are untouched.
    expect(await h.balanceOf(lakshmiId, 'TD')).toBe(2000);
    // Once closed, that year can no longer be corrected.
    await expect(correct()).rejects.toThrow('errors.leave.yearClosed');
  });

  const linesOfType = async (typeId: string, at: Date) => {
    await withScope(t.client.db, systemActor(t.orgId), (s) => proposeYearEnd(s, { now: at }));
    return t.client.db
      .select()
      .from(leaveYearEndLines)
      .where(eq(leaveYearEndLines.leaveTypeId, typeId));
  };
  const waitingFor = async (name: string, at: Date) =>
    (await h.as(kavita, (s) => listYearEndWaiting(s, { now: at })))
      .filter((w) => w.typeName === name)
      .map((w) => [w.personId, w.reason]);

  it('closes no balance while days asked last year to be paid are undecided, then applies the rule', async () => {
    const december = ist('2026-12-20', '10:00');
    pin(() => december);
    registerEncashmentValuer(async () => ({ amount: 10_000n, versionIds: [] }));
    const typeId = await yearEndType('TE', {
      yearEnd: { mode: 'carry', capDays: 5, excess: 'lapse' },
      encashment: { onRequest: true, maxDaysPerYear: 8, keepDays: 0 },
      payComponent: 'leave_paid',
    });
    const asked: string[] = [];
    for (const [actor, personId] of [
      [sameer, sameerId],
      [lakshmi, lakshmiId],
    ] as const) {
      await entry(personId, typeId, 10_000, '2026-06-01');
      const request = await h.as(actor, (s) =>
        requestEncashment(s, { leaveTypeId: typeId, milliDays: 2000 }, { now: december }),
      );
      asked.push(request.id);
      await entry(personId, typeId, 2000, '2027-01-01');
    }
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    // Neither balance is in the proposal, and the screen names both.
    expect(await linesOfType(typeId, january)).toEqual([]);
    expect((await waitingFor('Year-end TE', january)).sort()).toEqual(
      [
        [sameerId, 'payment'],
        [lakshmiId, 'payment'],
      ].sort(),
    );
    // One is refused after the close would have been, the other agreed.
    const approval = await h.approvalOf(asked[0]!);
    await h.as(second, (s) =>
      rejectRequest(s, approval.id, { comment: 'Not this year.' }, { now: january }),
    );
    await h.approve(second, asked[1]!, january);
    expect(await waitingFor('Year-end TE', january)).toEqual([]);
    const lines = await linesOfType(typeId, january);
    const of = (personId: string) => lines.find((l) => l.personId === personId);
    expect(of(sameerId)).toMatchObject({
      closingMilli: 10_000,
      carryMilli: 5000,
      lapseMilli: 5000,
    });
    expect(of(lakshmiId)).toMatchObject({ closingMilli: 8000, carryMilli: 5000, lapseMilli: 3000 });
    const runId = of(sameerId)!.runId;
    await h.as(kavita, (s) => submitYearEnd(s, runId, { now: january }));
    await h.approve(second, runId, january);
    expect(await h.balanceOf(sameerId, 'TE')).toBe(7000);
    expect(await h.balanceOf(lakshmiId, 'TE')).toBe(9000);
    expect(await heldOf(lakshmiId, typeId)).toBe(2000);
    registerEncashmentValuer(null);
  });

  it('closes no balance while a request to end leave of last year early is undecided', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    const typeId = await yearEndType('TF', { yearEnd: { mode: 'lapse' } });
    await entry(lakshmiId, typeId, 10_000, '2026-06-01');
    const [version] = await t.client.db
      .select({ id: leaveTypeVersions.id })
      .from(leaveTypeVersions)
      .where(eq(leaveTypeVersions.leaveTypeId, typeId));
    const [request] = await t.client.db
      .insert(leaveRequests)
      .values({
        orgId: t.orgId,
        personId: lakshmiId,
        leaveTypeId: typeId,
        leaveTypeVersionId: version!.id,
        fromDate: '2026-12-28',
        toDate: '2026-12-31',
        milliDays: 4000,
        reason: 'Away',
        status: 'approved',
      })
      .returning({ id: leaveRequests.id });
    const [early] = await t.client.db
      .insert(leaveCancellations)
      .values({
        orgId: t.orgId,
        requestId: request!.id,
        personId: lakshmiId,
        cancelFrom: '2026-12-30',
        reason: 'Back early',
      })
      .returning({ id: leaveCancellations.id });
    expect(await linesOfType(typeId, january)).toEqual([]);
    expect(await waitingFor('Year-end TF', january)).toEqual([[lakshmiId, 'earlyEnd']]);
    await t.client.db
      .update(leaveCancellations)
      .set({ status: 'rejected' })
      .where(eq(leaveCancellations.id, early!.id));
    expect(await linesOfType(typeId, january)).toMatchObject([{ lapseMilli: 10_000 }]);
  });

  it('lets no signed-in person do what only the pay run may', async () => {
    const id = randomUUID();
    for (const act of [
      (s: Parameters<typeof claimEncashments>[0]) => claimEncashments(s, id, [id]),
      (s: Parameters<typeof claimEncashments>[0]) => releaseEncashment(s, id),
      (s: Parameters<typeof claimEncashments>[0]) => markEncashmentPaid(s, id, id),
      (s: Parameters<typeof claimEncashments>[0]) => debitEncashment(s, id, null),
    ]) {
      await expect(h.as(kavita, act)).rejects.toThrow('errors.core.accessDenied');
    }
  });

  it('has a second person approve a change that turns the sandwich rule on', async () => {
    pin(() => now);
    const change = await typeInput('SL', { sandwich: true }, '2029-01-01');
    await expect(h.as(kavita, (s) => saveLeaveType(s, change))).rejects.toThrow(
      'errors.leave.rulesNeedApproval',
    );
    const filed = await h.as(kavita, (s) => submitLeaveType(s, change, { now }));
    const rulesThen = async () =>
      (await h.as(kavita, (s) => listLeaveTypes(s, { asOf: '2029-01-01' }))).find(
        (x) => x.code === 'SL',
      )!.version!.rules;
    expect(await rulesThen()).not.toHaveProperty('sandwich');
    await h.approve(second, filed.id, now);
    expect(await rulesThen()).toEqual({ sandwich: true });
  });

  it('records what unpaid leave was cut by once the penalty over it is reversed', async () => {
    pin(() => now);
    const typeId = await h.typeId('LOP');
    const [version] = await t.client.db
      .select({ id: leaveTypeVersions.id })
      .from(leaveTypeVersions)
      .where(and(eq(leaveTypeVersions.leaveTypeId, typeId), eq(leaveTypeVersions.paid, false)))
      .limit(1);
    // October: a later story reads this person's absences of early November.
    const dates = ['2026-10-20', '2026-10-21'];
    const [request] = await t.client.db
      .insert(leaveRequests)
      .values({
        orgId: t.orgId,
        personId: lakshmiId,
        leaveTypeId: typeId,
        leaveTypeVersionId: version!.id,
        fromDate: dates[0]!,
        toDate: dates[1]!,
        milliDays: 2000,
        breakdown: dates.map((date) => ({
          date,
          portion: 'full',
          milliDays: 1000,
          skipped: null,
          label: null,
        })),
        reason: 'Away',
        status: 'approved',
      })
      .returning();
    // A full day's penalty on one date, half a day's on the other, then the leave is recorded.
    const penalties = [];
    for (const [index, milliDays] of [1000, 500].entries()) {
      penalties.push(
        await h.as(kavita, (s) =>
          recordPenaltyLossOfPay(
            s,
            {
              personId: lakshmiId,
              date: dates[index]!,
              milliDays,
              reason: 'Late beyond the limit',
              ref: `lop:restore:${index}`,
            },
            { now },
          ),
        ),
      );
    }
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      recordLeaveLossOfPay(s, request!, null),
    );
    const unpaidOn = async (date: string) =>
      (
        await h.as(kavita, (s) =>
          lossOfPayRegister(s, { from: '2026-10-01', to: '2026-11-30', personId: lakshmiId }),
        )
      )
        .filter((r) => r.workDate === date && r.source === 'unpaid_leave')
        .reduce((sum, r) => sum + (r.kind === 'entry' ? r.milliDays : -r.milliDays), 0);
    expect([await unpaidOn(dates[0]!), await unpaidOn(dates[1]!)]).toEqual([0, 500]);
    for (const penalty of penalties) {
      await h.as(kavita, (s) =>
        reverseLossOfPay(s, { entryId: penalty.id, reason: 'Recorded in error' }, { now }),
      );
    }
    expect([await unpaidOn(dates[0]!), await unpaidOn(dates[1]!)]).toEqual([1000, 1000]);
    // Cancelled, the leave takes all of it back, the parts added later too.
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      reverseRequestLossOfPay(s, {
        requestId: request!.id,
        fromDate: dates[0]!,
        effectiveOn: '2026-11-06',
        createdBy: null,
        reason: 'Leave cancelled',
      }),
    );
    expect([await unpaidOn(dates[0]!), await unpaidOn(dates[1]!)]).toEqual([0, 0]);
  });

  it('checks a correction against what the open year end will leave', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    const typeId = await yearEndType('TG', { yearEnd: { mode: 'lapse' } });
    await entry(lakshmiId, typeId, 10_000, '2026-06-01');
    await entry(lakshmiId, typeId, 2000, '2027-01-01');
    const correct = (milliDays: number) =>
      h.as(kavita, (s) =>
        requestAdjustment(
          s,
          { personId: lakshmiId, leaveTypeId: typeId, milliDays, reason: 'Credited by mistake' },
          { now: january },
        ),
      );
    // Twelve in the balance, of which only the two new days will remain.
    await expect(correct(-4000)).rejects.toThrow('errors.leave.adjustmentBelowZero');
    const [first, second_] = [await correct(-2000), await correct(-2000)];
    await h.approve(second, first.id, january);
    await expect(h.approve(second, second_.id, january)).rejects.toThrow(
      'errors.leave.adjustmentBelowZero',
    );
    expect(await h.balanceOf(lakshmiId, 'TG')).toBe(10_000);
  });

  it('posts nothing again when an older year end is approved after the next one', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    const typeId = await yearEndType('TH', { yearEnd: { mode: 'lapse' } });
    await entry(lakshmiId, typeId, 10_000, '2026-06-01');
    const send = async (at: Date) => {
      const proposal = await h.as(kavita, (s) => proposeYearEnd(s, { now: at }));
      await h.as(kavita, (s) => submitYearEnd(s, proposal.runId!, { now: at }));
      return proposal.runId!;
    };
    const older = await send(january);
    const nextJanuary = ist('2028-01-05', '10:00');
    pin(() => nextJanuary);
    const newer = await send(nextJanuary);
    await h.approve(second, newer, nextJanuary);
    expect(await h.balanceOf(lakshmiId, 'TH')).toBe(0);
    await h.approve(second, older, nextJanuary);
    expect(await h.balanceOf(lakshmiId, 'TH')).toBe(0);
    pin(() => now);
  });

  it('tells HR once of a spell of absence without leave', async () => {
    pin(() => now);
    await h.as(kavita, async (s) => {
      await saveLeaveSettings(s, { absenceAlertDays: 3 });
      await recomputeDays(s, {
        personIds: [lakshmiId],
        from: '2026-11-02',
        to: '2026-11-05',
        now,
      });
    });
    const first = await h.as(kavita, (s) => runAbsenceAlerts(s, { now }));
    expect(first.alerts).toBe(1);
    expect((await h.as(kavita, (s) => runAbsenceAlerts(s, { now }))).alerts).toBe(0);
    const [alert] = await h.as(kavita, (s) => listAbsenceAlerts(s));
    expect(alert).toMatchObject({ personId: lakshmiId, fromDate: '2026-11-02', workingDays: 4 });
  });
});
