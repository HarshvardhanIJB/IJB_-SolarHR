import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { approvalRequests, leaveEncashments, leaveTypes } from '@solarhr/db';
import { approveRequest, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import {
  listEncashments,
  listLeaveTypes,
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
  runComputeSweep,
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
import { seedSettlements } from '@solarhr/module-settlements/seed';
import { registerLeavePayroll } from './index';

/*
 * Leave paid instead of taken, from the request to the paid pay run: the days are valued by the
 * settlement policy's formula, a second person approves, the August run carries one line for the
 * person and paying the run marks the encashment paid. Invented people and figures.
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
  let hr: Actor;
  let preparer: Actor;
  let verifier: Actor;
  let approver: Actor;
  let earned: string;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    await seedSettlements(t.client.db, t.orgId);
    registerLeaveSeams();
    registerLeavePayroll();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'LVP', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'LVP' });
    hr = team.hr;
    asha = await addEmployeeLogin(t, { name: team.fx.names.asha, personId: team.fx.persons.asha });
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
    await as(hr, async (s) => {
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
        rules: { encashment: { onRequest: true, maxDaysPerYear: 6, keepDays: 1 } },
      });
      await runAccrual(
        s,
        { from: '2026-01-01', to: '2026-09-28', personIds: [team.fx.persons.asha] },
        { now: clock },
      );
    });
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('refuses more than the yearly limit allows, then values the days and waits for a second person', async () => {
    await expect(
      as(asha, (s) =>
        requestEncashment(s, { leaveTypeId: earned, milliDays: 6500 }, { now: clock }),
      ),
    ).rejects.toThrow('errors.leave.encashTooMany');
    const made = await as(asha, (s) =>
      requestEncashment(s, { leaveTypeId: earned, milliDays: 2000 }, { now: clock }),
    );
    const [row] = await t.client.db
      .select()
      .from(leaveEncashments)
      .where(eq(leaveEncashments.id, made.id));
    expect(row).toMatchObject({ status: 'pending', milliDays: 2000 });
    // The amount is not stored readable.
    expect(row!.amountEnc).toBeTruthy();
    expect(row!.amountEnc).not.toMatch(/^\d+$/);
    const [approval] = await t.client.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, made.id));
    await expect(
      as(asha, (s) => approveRequest(s, approval!.id, { comment: null }, { now: clock })),
    ).rejects.toThrow();
    await as(hr, (s) => approveRequest(s, approval!.id, { comment: null }, { now: clock }));
  });

  it('puts one line on the next run and is paid when the run is paid', async () => {
    const [own] = await as(asha, (s) => listEncashments(s));
    expect(own!.status).toBe('approved');
    expect(BigInt(own!.amount!)).toBeGreaterThan(0n);
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
    );
    await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: clock }));
    expect((await runComputeSweep(t.client.db, { now: clock })).failed).toBe(0);
    const lines = async () => {
      const rows = await as(preparer, (s) => listRunPeople(s, { runId: run.id }));
      const mine = rows.find((r) => r.personName === team.fx.names.asha)!;
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId: run.id, personId: mine.personId }),
      );
      return sheet.sections
        .flatMap((x) => x.lines)
        .filter((l) => l.label.startsWith('Leave paid instead of taken'));
    };
    expect((await lines()).map((l) => [l.label, l.amount])).toEqual([
      ['Leave paid instead of taken (2 days)', own!.amount],
    ]);
    // A second compute takes it once.
    await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: clock }));
    expect((await runComputeSweep(t.client.db, { now: clock })).failed).toBe(0);
    expect(await lines()).toHaveLength(1);

    await as(preparer, (s) => sendForVerification(s, { runId: run.id }));
    await as(verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(approver, (s) => approveRun(s, { runId: run.id }));
    await as(preparer, (s) => lockRun(s, { runId: run.id }));
    await as(verifier, (s) =>
      recordPayment(
        s,
        { runId: run.id, paidOn: '2026-08-31', bankReference: 'UTR-RUN-LVP' },
        { now: clock },
      ),
    );
    const [paid] = await as(asha, (s) => listEncashments(s));
    expect(paid!.status).toBe('paid');
  });
});
