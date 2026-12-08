import { eq, sql } from '@solarhr/db/orm';
import { auditLog, employments, payAssignments } from '@solarhr/db';
import { approveRequest, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { getRegister, runOutputsSweep } from '@solarhr/module-payroll-outputs';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollOutputsForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-outputs/testing';
import {
  approveRun,
  createRun,
  getPersonSheet,
  getRun,
  listRunPeople,
  lockRun,
  queueCompute,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { proposeMovement } from './index';
import { seedMovementsForTest } from './testing';

/*
 * A seat move and the payroll of that month. Asha moves to another department on 16 August: she is
 * paid the whole month once, on one row, and the register shows her new department; Chetan, who
 * really joined on 10 August, is still paid for 22 days. Then the locked month refuses a move.
 */

const gate = await databaseTestGate();
const at = (date: string) => new Date(zonedMs(date, '10:00', 'Asia/Kolkata'));
const clock = at('2026-09-28');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

describe.skipIf(!gate.available)('a seat move and payroll (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let runId: string;
  const newSeat = '00000000-0000-4000-8000-0000000055a1';

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const approve = async (approvalRequestId: string) =>
    as(team.reviewer, (s) => approveRequest(s, approvalRequestId));

  const basicOf = async (key: 'asha' | 'chetan') => {
    const sheet = await as(preparer, (s) =>
      getPersonSheet(s, { runId, personId: team.fx.persons[key] }),
    );
    return sheet.sections
      .find((x) => x.section === 'earnings')!
      .lines.find((l) => l.label === 'Basic')!.amount;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    await seedPayrollOutputsForTest(t);
    await seedMovementsForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WMV', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WMV', noBank: [] });
    preparer = await (
      await createCompStaff(t, { name: 'Prema Demo-Move', roleKey: 'payroll' })
    ).actor();
    verifier = await (
      await createCompStaff(t, { name: 'Vikram Demo-Move', roleKey: 'payroll' })
    ).actor();
    // A vacant seat in Quality, of the team's own legal entity.
    await t.client.db.execute(sql`
      insert into positions (id, org_id, code) values (${newSeat}, ${t.orgId}, 'WMV-MOVE')`);
    await t.client.db.execute(sql`
      insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id)
      select v.org_id, ${newSeat}, '2024-04-01', 'active', 'Quality Engineer', d.id, v.grade_id, v.legal_entity_id
        from employments e
        join position_versions v on v.position_id = e.position_id and v.effective_to is null
        join departments d on d.org_id = v.org_id and d.code = 'QA'
       where e.id = ${team.employments.asha}`);

    const payBefore = await t.client.db
      .select()
      .from(payAssignments)
      .where(eq(payAssignments.employmentId, team.employments.asha));
    const move = await as(team.hr, (s) =>
      proposeMovement(s, {
        personId: team.fx.persons.asha,
        kind: 'transfer',
        effectiveOn: '2026-08-16',
        toPositionId: newSeat,
        reason: 'Moving to the quality team',
      }),
    );
    await approve(move.approvalRequestId);
    // The pay rows are exactly what they were.
    expect(
      await t.client.db
        .select()
        .from(payAssignments)
        .where(eq(payAssignments.employmentId, team.employments.asha)),
    ).toEqual(payBefore);

    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
    );
    runId = run.id;
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    const swept = await runComputeSweep(t.client.db, { now: clock });
    expect(swept.failed).toBe(0);
  }, 600_000);

  afterAll(async () => {
    pin(false);
    await storage?.cleanup();
    await t?.drop();
  });

  it('pays the person who moved once, for the whole month', async () => {
    const rows = await as(preparer, (s) => listRunPeople(s, { runId }));
    expect(rows).toHaveLength(7);
    const asha = rows.filter((r) => r.personName === team.fx.names.asha);
    expect(asha).toHaveLength(1);
    expect(asha[0]!.flags).not.toContain('joined');
    expect(asha[0]!.flags).not.toContain('left');
    expect(asha[0]!.employeeCode).toBeTruthy();
    // ₹7,20,000 a year: the whole of August.
    expect(asha[0]!.gross).toBe('6000000');
    const sheet = await as(preparer, (s) =>
      getPersonSheet(s, { runId, personId: team.fx.persons.asha }),
    );
    expect(sheet.time).toMatchObject({
      employedFrom: '2026-08-01',
      employedDays: '31',
      payableDays: '31',
      basisDays: '31',
    });
    // The employment is the same one, now in the new seat since the 16th.
    const [live] = await t.client.db
      .select()
      .from(employments)
      .where(eq(employments.id, team.employments.asha));
    expect(live).toMatchObject({ positionId: newSeat, startDate: '2026-08-16', endDate: null });
  });

  it('names who proposed and who approved on the seat move’s own audit rows', async () => {
    const rows = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'org.employment.move'));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.metadata).toMatchObject({
      proposedBy: team.hr.userId,
      approvedBy: team.reviewer.userId,
    });
  });

  it('still pays a real mid-month joiner for their days only', async () => {
    const rows = await as(preparer, (s) => listRunPeople(s, { runId }));
    const chetan = rows.find((r) => r.personName === team.fx.names.chetan)!;
    expect(chetan.flags).toContain('joined');
    // 22 of 31 days. Basic: ₹40,000 a month × 22/31 = ₹28,387; all earnings together ₹57,805.
    expect(chetan.gross).toBe('5780500');
    expect(await basicOf('chetan')).toBe('2838700');
    // The person who moved has the whole Basic of ₹30,000.
    expect(await basicOf('asha')).toBe('3000000');
  });

  it('goes stale when a move changes a pay input of a run already worked out, and not otherwise', async () => {
    const stale = async () => (await as(preparer, (s) => getRun(s, { runId }))).stale;
    const [bala] = (
      await t.client.db.execute<{ department_id: string; other_grade: string }>(sql`
        select (select id from departments where org_id = ${t.orgId} and code = 'QA') as department_id,
               (select g.id from grades g where g.org_id = ${t.orgId}
                  and g.id not in (select v.grade_id from employments e
                        join position_versions v on v.position_id = e.position_id
                         and v.effective_to is null
                       where e.person_id = ${team.fx.persons.dev}) limit 1) as other_grade`)
    ).rows;
    const change = async (
      key: 'bala' | 'dev',
      kind: 'transfer' | 'promotion',
      changes: { departmentId?: string; gradeId?: string },
    ) => {
      const move = await as(team.hr, (s) =>
        proposeMovement(s, {
          personId: team.fx.persons[key],
          kind,
          effectiveOn: '2026-08-20',
          changes,
          reason: 'Changed while the run is open',
        }),
      );
      await approve(move.approvalRequestId);
    };
    // A department changes no figure: the register reads it from the record, so nothing is stale.
    await change('bala', 'transfer', { departmentId: bala!.department_id });
    expect(await stale()).toEqual([]);
    // A grade is an input of the rules: the run says so and cannot go on until worked out again.
    await change('dev', 'promotion', { gradeId: bala!.other_grade });
    const found = await stale();
    expect(found.map((f) => f.reason)).toContain('pay_changed');
    expect(found.find((f) => f.reason === 'pay_changed')!.people.map((x) => x.id)).toEqual([
      team.fx.persons.dev,
    ]);
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    await runComputeSweep(t.client.db, { now: clock });
    expect(await stale()).toEqual([]);
  }, 600_000);

  it('shows the new department on the register, and then refuses a move into the locked month', async () => {
    await as(preparer, (s) => sendForVerification(s, { runId }));
    await as(verifier, (s) => verifyRun(s, { runId }));
    await as(team.reviewer, (s) => approveRun(s, { runId }));
    // An approved run is as settled as a locked one.
    await expect(
      as(team.hr, (s) =>
        proposeMovement(s, {
          personId: team.fx.persons.asha,
          kind: 'redesignation',
          effectiveOn: '2026-08-31',
          changes: { title: 'Senior Quality Engineer' },
          reason: 'The role has grown',
        }),
      ),
    ).rejects.toMatchObject({ code: 'errors.movements.periodLocked.2026-09-01' });
    await as(preparer, (s) => lockRun(s, { runId }));
    const outputs = await runOutputsSweep(t.client.db, {
      deps: { store: storage.store },
      now: clock,
    });
    expect(outputs.failed).toBe(0);
    const register = await as(preparer, (s) => getRegister(s, { runId }));
    const asha = register.rows.filter((r) => r.name === team.fx.names.asha);
    expect(asha).toHaveLength(1);
    expect(asha[0]).toMatchObject({ department: 'Quality', gross: '6000000', payableDays: '31' });

    const again = (effectiveOn: string) =>
      as(team.hr, (s) =>
        proposeMovement(s, {
          personId: team.fx.persons.asha,
          kind: 'redesignation',
          effectiveOn,
          changes: { title: 'Senior Quality Engineer' },
          reason: 'The role has grown',
        }),
      );
    await expect(again('2026-08-31')).rejects.toMatchObject({
      code: 'errors.movements.periodLocked.2026-09-01',
    });
    await expect(again('2026-09-01')).resolves.toMatchObject({ id: expect.any(String) });
  });
});
