import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { recomputeDays, resetSeams } from '@solarhr/module-attendance';
import {
  applyForLeave,
  balancesFor,
  listAbsenceAlerts,
  listYearEnds,
  overrideLeave,
  previewLeave,
  proposeYearEnd,
  registerLeaveSeams,
  runAbsenceAlerts,
  runAccrual,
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
    await addEmployeeLogin(t, { name: 'Lakshmi Demo-Rules', personId: lakshmiId });
    registerLeaveSeams();
    pin(() => now);
    await h.as(kavita, async (s) => {
      await runAccrual(s, { from: '2026-01-01', to: '2026-11-06' }, { now });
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
    await expect(h.approve(kavita, row.id, now)).rejects.toThrow();
    await h.approve(second, row.id, now);
  });

  it('proposes the year end, moves nothing until a second person approves, and nothing twice', async () => {
    const january = ist('2027-01-05', '10:00');
    pin(() => january);
    await h.as(kavita, (s) =>
      runAccrual(s, { from: '2026-11-01', to: '2026-12-31' }, { now: january }),
    );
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
    expect(await h.balanceOf(sameerId, 'CL')).toBe(before.casual);
    await h.as(kavita, (s) => submitYearEnd(s, proposal.runId!, { now: january }));
    expect(await h.balanceOf(sameerId, 'CL')).toBe(before.casual);
    await expect(h.approve(kavita, proposal.runId!, january)).rejects.toThrow();
    await h.approve(second, proposal.runId!, january);

    expect(await h.balanceOf(sameerId, 'CL')).toBe(0);
    expect(await h.balanceOf(sameerId, 'EL')).toBe(Math.min(before.earned, 5000));
    const again = await h.as(kavita, (s) => proposeYearEnd(s, { now: january }));
    expect(again.lines).toBe(0);
    const runs = await h.as(kavita, (s) => listYearEnds(s));
    expect(runs.map((r) => r.status)).toEqual(['approved']);
    const balances = await h.as(sameer, (s) =>
      balancesFor(s, { personId: sameerId, asOf: '2027-01-05' }),
    );
    expect(balances.find((b) => b.code === 'CL')!.balanceMilli).toBe(0);
  });

  it('tells HR once of a spell of absence without leave', async () => {
    pin(() => now);
    await h.as(kavita, async (s) => {
      await saveLeaveSettings(s, { yearStartMonth: 1, absenceAlertDays: 3 });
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
