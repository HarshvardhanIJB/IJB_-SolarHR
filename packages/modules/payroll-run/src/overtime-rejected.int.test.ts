import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  companyChangeRequests,
  periodCloseOvertime,
  periodCloseSnapshotPeople,
  personOvertimeClasses,
} from '@solarhr/db';
import { approveRequest, DEFAULT_OVERTIME_RULES, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { requestDuty, setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { addEmployeeLogin } from '@solarhr/module-period-close/testing';
import {
  createRun,
  getPersonSheet,
  queueCompute,
  runComputeSweep,
  setPayrollRunClockOverride,
} from './index';
import {
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from './testing';

/*
 * A month's overtime figures rejected, to the payslip: with the statutory floor on, someone eligible
 * whose approved overtime is then rejected for the month is paid no overtime by either count. Invented
 * team; every date fixed and the clocks pinned.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const DAY = '2026-08-13';
const CLOSING = at('2026-09-28');
const pin = (fn: (() => Date) | null) => {
  for (const set of [
    setClockOverride,
    setLeaveClockOverride,
    setPeriodCloseClockOverride,
    setPayrollRunClockOverride,
  ])
    set(fn);
};

describe.skipIf(!gate.available)('rejected overtime (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let periodId: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    registerLeaveSeams();
    pin(() => at('2026-08-12'));
    team = await createPayrollTeam(t, { prefix: 'ORJ', joinerStart: '2026-08-10' });
    preparer = await (
      await createCompStaff(t, { name: 'Prema Preparer Demo-Ot', roleKey: 'payroll' })
    ).actor();
    const bala = team.fx.persons.bala;
    const login = await addEmployeeLogin(t, {
      name: team.fx.names.bala,
      personId: bala,
      roleKey: 'employee',
    });
    await t.client.db.insert(personOvertimeClasses).values({
      orgId: t.orgId,
      personId: bala,
      overtimeClass: 'eligible',
      effectiveFrom: '2026-07-26',
      reason: 'Duties checked.',
      status: 'approved',
      decidedAt: at('2026-07-20'),
      decidedBy: team.hr.userId,
      createdBy: team.admin.userId,
    });
    // The company pays at least the statutory figure, chosen before the month began.
    const [chosen] = await t.client.db
      .insert(companyChangeRequests)
      .values({
        orgId: t.orgId,
        subject: 'setting',
        kind: 'update',
        label: 'Overtime rules',
        payload: { overtimeRules: { ...DEFAULT_OVERTIME_RULES, statutoryFloor: true } },
        effectiveOn: '2026-07-01',
        createdBy: team.admin.userId,
      })
      .returning({ id: companyChangeRequests.id });
    await t.client.db
      .update(companyChangeRequests)
      .set({ status: 'approved', decidedAt: at('2026-07-01'), decidedBy: team.hr.userId })
      .where(eq(companyChangeRequests.id, chosen!.id));
    // Asked and approved before the day.
    const asked = await as(login, (s) =>
      requestDuty(
        s,
        { workDate: DAY, kind: 'overtime', plannedMinutes: 120, reason: 'Panel fitting.' },
        { now: at('2026-08-12') },
      ),
    );
    const [request] = await t.client.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, asked.id));
    await as(team.managers.lead, (s) =>
      approveRequest(s, request!.id, { comment: null }, { now: at('2026-08-12', '18:00') }),
    );
    pin(() => CLOSING);
    periodId = await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      overtime: [{ person: 'bala', date: DAY, out: '20:00' }],
      rejectOvertime: ['bala'],
      holidays: ['2026-08-15'],
      now: CLOSING,
    });
  }, 600_000);
  afterAll(() => {
    pin(null);
    return t?.drop();
  });

  it('is marked rejected by the close', async () => {
    const bala = team.fx.persons.bala;
    const [row] = await t.client.db
      .select({ status: periodCloseOvertime.status })
      .from(periodCloseOvertime)
      .where(
        and(eq(periodCloseOvertime.periodId, periodId), eq(periodCloseOvertime.personId, bala)),
      );
    expect(row!.status).toBe('rejected');
    const [closed] = await t.client.db
      .select({
        minutes: periodCloseSnapshotPeople.overtimeMinutes,
        statutory: periodCloseSnapshotPeople.overtimeStatutory,
      })
      .from(periodCloseSnapshotPeople)
      .where(
        and(
          eq(periodCloseSnapshotPeople.periodId, periodId),
          eq(periodCloseSnapshotPeople.personId, bala),
        ),
      );
    expect(closed!.minutes).toBe(0);
    expect(closed!.statutory).toMatchObject({ minutes: 120, rejected: true });
  });

  it('is paid no overtime by the run, by either count', async () => {
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
    );
    await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: CLOSING }));
    expect((await runComputeSweep(t.client.db, { now: CLOSING })).failed).toBe(0);
    const sheet = await as(preparer, (s) =>
      getPersonSheet(s, { runId: run.id, personId: team.fx.persons.bala }),
    );
    const labels = sheet.sections.flatMap((s) => s.lines.map((l) => l.label));
    expect(labels).toContain('Basic');
    expect(labels.filter((label) => label.startsWith('Overtime'))).toEqual([]);
  });
});
