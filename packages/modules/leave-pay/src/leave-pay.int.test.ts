import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  employments,
  leaveEncashments,
  leaveLedgerEntries,
  leaveTypes,
} from '@solarhr/db';
import {
  approveRequest,
  rejectRequest,
  systemActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import {
  closeLeaversEncashments,
  listEncashments,
  listLeaveTypes,
  myEncashOptions,
  requestEncashment,
  runAccrual,
  saveLeaveType,
  setLeaveClockOverride,
  registerLeaveSeams,
} from '@solarhr/module-leave';
import { addEmployeeLogin } from '@solarhr/module-leave/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  approveRun,
  createRun,
  getPersonSheet,
  listRunPeople,
  lockRun,
  queueCompute,
  recordPayment,
  requestHold,
  runComputeSweep,
  saveAdjustmentType,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { seedPayrollOutputs } from '@solarhr/module-payroll-outputs/seed';
import { seedSettlements } from '@solarhr/module-settlements/seed';
import { registerLeavePayroll } from './index';

/*
 * Leave paid instead of taken, from the request to the paid pay run. Approval holds the days without
 * moving the balance; a refusal frees them; the run that pays them debits them when it is locked; a
 * person whose pay is held in that run keeps them held. The amount follows the settlement policy's
 * formula and the line follows a payroll catalogue entry. Invented people and figures.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const clock = at('2026-09-28');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

describe.skipIf(!gate.available)('leave encashment through payroll (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let asha: Actor;
  let bala: Actor;
  let hr: Actor;
  let preparer: Actor;
  let verifier: Actor;
  let approver: Actor;
  let earned: string;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const asSystem = <R>(work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, systemActor(t.orgId), work);
  const approvalOf = async (entityId: string) => {
    const [row] = await t.client.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entityId));
    return row!.id;
  };
  const ask = async (who: Actor, milliDays: number) =>
    as(who, (s) => requestEncashment(s, { leaveTypeId: earned, milliDays }, { now: clock }));
  const decide = (who: Actor, entityId: string) =>
    approvalOf(entityId).then((id) =>
      as(who, (s) => approveRequest(s, id, { comment: null }, { now: clock })),
    );
  const balance = async (personId: string) => {
    const rows = await t.client.db
      .select({ milli: leaveLedgerEntries.milliDays })
      .from(leaveLedgerEntries)
      .where(
        and(eq(leaveLedgerEntries.personId, personId), eq(leaveLedgerEntries.leaveTypeId, earned)),
      );
    return rows.reduce((sum, r) => sum + r.milli, 0);
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    await seedSettlements(t.client.db, t.orgId);
    // The payslip rights the amount is shown under.
    await seedPayrollOutputs(t.client.db, t.orgId);
    registerLeaveSeams();
    registerLeavePayroll();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'LVP', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'LVP' });
    hr = team.hr;
    asha = await addEmployeeLogin(t, { name: team.fx.names.asha, personId: team.fx.persons.asha });
    bala = await addEmployeeLogin(t, { name: team.fx.names.bala, personId: team.fx.persons.bala });
    const staff = async (name: string) =>
      (await createCompStaff(t, { name: `${name} Demo-Lvp`, roleKey: 'payroll' })).actor();
    preparer = await staff('Prema Preparer');
    verifier = await staff('Rohan Verifier');
    approver = team.reviewer;
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    const [type] = await t.client.db
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(eq(leaveTypes.code, 'EL'));
    earned = type!.id;
    await asSystem(async (s) => {
      await saveAdjustmentType(s, {
        key: 'leave_paid',
        label: 'Leave paid',
        kind: 'earning',
        category: 'other_excluded',
        taxable: true,
      });
      const el = (await listLeaveTypes(s, { asOf: '2026-09-28' })).find((x) => x.code === 'EL')!;
      const v = el.version!;
      await saveLeaveType(s, {
        id: el.id,
        code: el.code,
        name: el.name,
        category: 'earned',
        effectiveFrom: '2026-09-01',
        paid: v.paid,
        halfDaysAllowed: v.halfDaysAllowed,
        documentAfterDays: v.documentAfterDays,
        accrues: v.accrues,
        eligibleGender: null,
        eligibleEmploymentTypes: [],
        rules: {
          encashment: { onRequest: true, maxDaysPerYear: 6, keepDays: 1 },
          payComponent: 'leave_paid',
        },
      });
      await runAccrual(
        s,
        {
          from: '2026-01-01',
          to: '2026-09-28',
          personIds: [team.fx.persons.asha, team.fx.persons.bala, team.fx.persons.dev],
        },
        { now: clock },
      );
    });
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('values the days, holds them on approval without moving the balance, and frees a refusal', async () => {
    await expect(ask(asha, 6500)).rejects.toThrow('errors.leave.encashTooMany');
    const before = await balance(team.fx.persons.asha);
    const made = await ask(asha, 2000);
    const [row] = await t.client.db
      .select()
      .from(leaveEncashments)
      .where(eq(leaveEncashments.id, made.id));
    expect(row).toMatchObject({ status: 'pending', milliDays: 2000, debitedAt: null });
    // The amount is not stored readable.
    expect(row!.amountEnc).toBeTruthy();
    expect(row!.amountEnc).not.toMatch(/^\d+$/);
    await expect(decide(asha, made.id)).rejects.toThrow();
    await decide(hr, made.id);
    expect(await balance(team.fx.persons.asha)).toBe(before);
    const options = () => as(asha, (s) => myEncashOptions(s, { now: clock }));
    expect((await options())[0]!.heldMilli).toBe(2000);

    const refused = await ask(asha, 1000);
    expect((await options())[0]!.heldMilli).toBe(3000);
    const approval = await approvalOf(refused.id);
    await as(hr, (s) => rejectRequest(s, approval, { comment: 'Not this month' }, { now: clock }));
    expect((await options())[0]!.heldMilli).toBe(2000);

    // The rupee value is for a reader of the person's payslip: their own, or both pay rights.
    const [own] = await as(asha, (s) => listEncashments(s));
    expect(own!.amount).not.toBeNull();
    const executive = await (
      await createCompStaff(t, { name: 'Hema Demo-Lvp', roleKey: 'hr_executive' })
    ).actor();
    const seen = await as(executive, (s) => listEncashments(s));
    expect(seen.length).toBeGreaterThan(0);
    for (const item of seen) expect(item.amount).toBeNull();
    const payroll = await as(preparer, (s) => listEncashments(s));
    expect(payroll.some((item) => item.amount !== null)).toBe(true);
  });

  it('debits when the paying run locks, keeps a held person’s days held, and is paid with the run', async () => {
    const theirs = await ask(bala, 1000);
    await decide(hr, theirs.id);
    const before = {
      asha: await balance(team.fx.persons.asha),
      bala: await balance(team.fx.persons.bala),
    };
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
    );
    const hold = await as(preparer, (s) =>
      requestHold(s, {
        runId: run.id,
        personId: team.fx.persons.bala,
        reason: 'Bank account awaited from the employee.',
      }),
    );
    await decide(approver, hold.id);
    const compute = async () => {
      await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: clock }));
      expect((await runComputeSweep(t.client.db, { now: clock })).failed).toBe(0);
    };
    await compute();
    const lines = async () => {
      const rows = await as(preparer, (s) => listRunPeople(s, { runId: run.id }));
      const mine = rows.find((r) => r.personName === team.fx.names.asha)!;
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId: run.id, personId: mine.personId }),
      );
      return sheet.sections.flatMap((x) => x.lines).filter((l) => l.label.startsWith('Leave paid'));
    };
    expect((await lines()).map((l) => l.label)).toEqual(['Leave paid (2 days)']);
    // A second compute takes it once, and nothing has left the balance yet.
    await compute();
    expect(await lines()).toHaveLength(1);
    expect(await balance(team.fx.persons.asha)).toBe(before.asha);

    await as(preparer, (s) => sendForVerification(s, { runId: run.id }));
    await as(verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(approver, (s) => approveRun(s, { runId: run.id }));
    await as(preparer, (s) => lockRun(s, { runId: run.id }));
    expect(await balance(team.fx.persons.asha)).toBe(before.asha - 2000);
    expect(await balance(team.fx.persons.bala)).toBe(before.bala);

    await as(verifier, (s) =>
      recordPayment(
        s,
        { runId: run.id, paidOn: '2026-08-31', bankReference: 'UTR-RUN-LVP' },
        { now: clock },
      ),
    );
    const rows = await t.client.db.select().from(leaveEncashments);
    const statusOf = (personId: string) =>
      rows.filter((r) => r.personId === personId && r.status !== 'rejected').map((r) => r.status);
    expect(statusOf(team.fx.persons.asha)).toEqual(['paid']);
    expect(statusOf(team.fx.persons.bala)).toEqual(['approved']);
    expect(await balance(team.fx.persons.bala)).toBe(before.bala);
  });

  it('cancels what a leaver was not yet paid and leaves every day to the settlement', async () => {
    const devId = team.fx.persons.dev;
    const dev = await addEmployeeLogin(t, { name: team.fx.names.dev, personId: devId });
    const approved = await ask(dev, 1000);
    await decide(hr, approved.id);
    const waiting = await ask(dev, 500);
    const before = await balance(devId);
    await t.client.db
      .update(employments)
      .set({ endDate: '2026-09-20' })
      .where(eq(employments.personId, devId));
    expect((await asSystem((s) => closeLeaversEncashments(s, '2026-09-28'))) >= 2).toBe(true);
    const rows = await t.client.db
      .select()
      .from(leaveEncashments)
      .where(eq(leaveEncashments.personId, devId));
    expect(rows.map((r) => [r.id, r.status]).sort()).toEqual(
      [
        [approved.id, 'withdrawn'],
        [waiting.id, 'withdrawn'],
      ].sort(),
    );
    // Nothing left the balance, and a second look finds nothing to do.
    expect(await balance(devId)).toBe(before);
    expect(await asSystem((s) => closeLeaversEncashments(s, '2026-09-28'))).toBe(0);
    await expect(ask(dev, 500)).rejects.toThrow();
  });
});
