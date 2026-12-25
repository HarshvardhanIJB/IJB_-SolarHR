import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  payrollRunPeople,
  roleAssignments,
  rolePermissions,
  roles,
} from '@solarhr/db';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { addEmployeeLogin } from '@solarhr/module-period-close/testing';
import {
  addFormerEmployees,
  approveRun,
  cancelRun,
  createRun,
  getPersonSheet,
  getVariance,
  listAdjustmentTypes,
  lockRun,
  markReviewed,
  queueCompute,
  registerFormerPaymentCheck,
  registerTaxDeclarationSource,
  requestAdjustment,
  requestHold,
  runChecks,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import {
  proposeWindow,
  registerTaxDeclarationsModule,
  saveDraft,
  submitDeclaration,
} from './index';
import { seedTaxDeclarations } from './seed';
import { declarationSource } from './source';

/*
 * Who computes a run reads the declarations of the people in it, and no one else's: the question is
 * whether they may prepare the run (its legal entity), not where each member is employed today. A
 * preparer limited to one entity or to a department computes a run holding someone who was rehired
 * into another entity and someone about to transfer there, and pays a former employee after exit.
 * Someone who may not prepare that run is told whose declaration they could not read. The scoped
 * preparers hold only the right to prepare and to see runs, so nothing but the run lets them read.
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

describe.skipIf(!gate.available)('a pay run and who may read its declarations (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let ofEntity: Actor;
  let ofDepartment: Actor;
  let ofAnotherEntity: Actor;
  let ofTeam: Actor;
  let verifier: Actor;
  let bala: Actor;
  let runId: string;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);

  const payRows = (actor: Actor, personId: string) =>
    as(actor, async (s) =>
      (
        await s.tx.execute<{ kind: string }>(
          sql`select kind from tax_pay_rows(${t.orgId}::uuid, ${personId}::uuid, '2026-27')`,
        )
      ).rows.map((r) => r.kind),
    );

  /** Computes the run as someone; returns the people whose declaration they could not read. */
  const computeAs = async (actor: Actor): Promise<string[]> => {
    await as(actor, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    const rows = await db()
      .select({ personId: payrollRunPeople.personId, codes: payrollRunPeople.issueCodes })
      .from(payrollRunPeople)
      .where(eq(payrollRunPeople.runId, runId));
    return rows
      .filter((r) => (r.codes as string[]).includes('DECLARATION_WITHHELD'))
      .map((r) => r.personId);
  };

  /** What stands between the run and sending it: each blocking check and whom it names. */
  const blocking = async () =>
    (await as(preparer, (s) => runChecks(s, { runId }))).checks
      .filter((c) => c.severity === 'blocking')
      .map((c) => [c.key, c.items.map((i) => `${i.personName}: ${i.detail ?? ''}`)]);

  /** Ends the person's job and starts another in a seat of another entity (test data only). */
  const moveElsewhere = async (personId: string, lastDay: string, firstDay: string) => {
    const seat = randomUUID();
    await db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`
        insert into position_versions
        select * from jsonb_populate_record(null::position_versions, (
          select to_jsonb(v) || jsonb_build_object(
            'id', gen_random_uuid(), 'position_id', ${seat}::uuid, 'effective_from', '2020-01-01',
            'effective_to', null, 'legal_entity_id', (
              select id from legal_entities
               where org_id = ${t.orgId}::uuid and id <> ${team.fx.entityId}::uuid limit 1))
            from position_versions v join employments e on e.position_id = v.position_id
           where e.person_id = ${personId}::uuid
           order by v.effective_from desc limit 1))`);
      const job = randomUUID();
      await tx.execute(sql`
        with had as (
          update employments set end_date = ${lastDay}
           where person_id = ${personId}::uuid and end_date is null returning *),
        moved as (
          insert into employments
          select (jsonb_populate_record(null::employments, to_jsonb(had) || jsonb_build_object(
            'id', ${job}::uuid, 'position_id', ${seat}::uuid, 'start_date', ${firstDay}::text,
            'end_date', null, 'continued_by_employment_id', null))).*
            from had)
        insert into employment_details
        select (jsonb_populate_record(null::employment_details, to_jsonb(d) || jsonb_build_object(
          'id', gen_random_uuid(), 'employment_id', ${job}::uuid,
          'employee_code', d.employee_code || '-N'))).*
          from employment_details d join had on had.id = d.employment_id`);
    });
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    await seedTaxDeclarations(db(), t.orgId);
    registerLeaveSeams();
    registerTaxDeclarationsModule();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'TXR', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'TXR' });
    preparer = await (
      await createCompStaff(t, { name: 'Prema Preparer Demo-Scope', roleKey: 'payroll' })
    ).actor();

    const role = async (key: string, permissions: string[]) => {
      const [made] = await db()
        .insert(roles)
        .values({ orgId: t.orgId, key, name: key })
        .returning({ id: roles.id });
      for (const permission of permissions)
        await db().insert(rolePermissions).values({ orgId: t.orgId, roleId: made!.id, permission });
      return made!.id;
    };
    const preparerOnly = await role('preparer_only', ['payroll.run.prepare', 'payroll.run.read']);
    await role('run_reader', ['payroll.run.read']);
    const code = async (query: ReturnType<typeof sql>) =>
      (await db().execute<{ id: string; code: string }>(query)).rows[0]!;
    const own = await code(
      sql`select id, code from legal_entities where id = ${team.fx.entityId}::uuid`,
    );
    const other = await code(
      sql`select id, code from legal_entities
           where org_id = ${t.orgId}::uuid and id <> ${team.fx.entityId}::uuid limit 1`,
    );
    const elsewhere = await code(
      sql`select id, code from departments
           where org_id = ${t.orgId}::uuid and id <> ${team.fx.departmentId}::uuid limit 1`,
    );
    ofEntity = await (
      await createCompStaff(t, {
        name: 'Esha Entity Demo-Scope',
        roleKey: 'preparer_only',
        scope: { entity: own.code },
      })
    ).actor();
    // Sees every run, and prepares as of a department none of the team is in.
    const withPrepare = async (
      name: string,
      scopeType: 'department' | 'entity' | 'team',
      ref: string | null,
    ) => {
      const staff = await createCompStaff(t, { name, roleKey: 'run_reader' });
      await db()
        .insert(roleAssignments)
        .values({
          orgId: t.orgId,
          userId: (await staff.actor()).userId!,
          roleId: preparerOnly,
          scopeType,
          scopeRef: ref,
          effectiveFrom: '2024-04-01',
        });
      return staff.actor();
    };
    ofDepartment = await withPrepare('Devika Department Demo-Scope', 'department', elsewhere.id);
    ofAnotherEntity = await withPrepare('Omar Otherentity Demo-Scope', 'entity', other.id);
    ofTeam = await withPrepare('Tara Team Demo-Scope', 'team', null);
    verifier = await (
      await createCompStaff(t, { name: 'Vikram Verifier Demo-Scope', roleKey: 'payroll' })
    ).actor();
    bala = await addEmployeeLogin(t, {
      name: team.fx.names.bala,
      personId: team.fx.persons.bala,
      roleKey: 'employee',
    });

    const window = await as(preparer, (s) =>
      proposeWindow(s, {
        taxYear: '2026-27',
        declareOpens: '2026-04-01',
        declareCloses: '2026-09-30',
        proofOpens: '2026-04-01',
        proofCloses: '2027-01-31',
        verifiedOnlyFrom: '2027-01',
      }),
    );
    const [approval] = await db()
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, 'tax.declaration_window'),
          eq(approvalRequests.entityId, window.id),
        ),
      )
      .orderBy(desc(approvalRequests.createdAt));
    await as(team.hr, (s) => approveRequest(s, approval!.id, { comment: null }, { now: clock }));
    for (const actor of [team.managers.director, team.managers.lead, bala]) {
      await as(actor, (s) =>
        saveDraft(s, {
          taxYear: '2026-27',
          regime: 'old',
          data: { claims: { investments: '15000000' } },
        }),
      );
      await as(actor, (s) => submitDeclaration(s, { taxYear: '2026-27' }));
    }
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    // September too, for the after-exit payment: a manager has nobody to confirm once people moved.
    await closeAttendancePeriod(t, team, { from: '2026-08-26', to: '2026-09-25', now: clock });
    // The director was rehired into another entity after September; the lead transfers there in March.
    await moveElsewhere(team.fx.persons.director, '2026-09-30', '2026-10-01');
    await moveElsewhere(team.fx.persons.lead, '2027-02-28', '2027-03-01');
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('reads nothing of someone in no run of theirs', async () => {
    for (const actor of [ofEntity, ofDepartment, ofAnotherEntity, ofTeam])
      for (const key of ['director', 'lead', 'head'] as const)
        expect(await payRows(actor, team.fx.persons[key])).toEqual([]);
    runId = (
      await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
      )
    ).id;
  });

  // The application puts no scope on the right to prepare beyond sight of the run, so a grant for a
  // team computes the whole run too.
  it('computes for a preparer limited to the run’s entity, a department or a team', async () => {
    for (const actor of [ofEntity, ofDepartment, ofTeam]) {
      expect(await computeAs(actor)).toEqual([]);
      expect(await payRows(actor, team.fx.persons.director)).toEqual(['allowed', 'version']);
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: team.fx.persons.director }),
      );
      const old = sheet.tax!.regimes.find((r) => r.regime === 'old')!;
      expect(old.lines.find((l) => l.key === 'deduction.investments')?.amount).toBe('15000000');
    }
  });

  it('names whose declaration someone of another entity could not read, and holds the run', async () => {
    const checks = () => as(preparer, (s) => runChecks(s, { runId }));
    // Computed by someone who could read them all, nothing stands in the way of sending it.
    expect(await blocking()).toEqual([]);
    const director = team.fx.persons.director;

    expect(await computeAs(ofAnotherEntity)).toContain(director);
    const after = await checks();
    expect(after.checks.filter((c) => c.severity === 'blocking').map((c) => c.key)).toEqual([
      'engine_blocked',
    ]);
    expect(after.checks.find((c) => c.key === 'engine_blocked')!.items).toContainEqual(
      expect.objectContaining({
        personName: team.fx.names.director,
        detail: 'DECLARATION_WITHHELD',
      }),
    );
    // No figure is left from the computation before: nothing to send on with a tax amount in it.
    const [row] = await db()
      .select({
        status: payrollRunPeople.resultStatus,
        input: payrollRunPeople.inputEnc,
        result: payrollRunPeople.resultEnc,
      })
      .from(payrollRunPeople)
      .where(and(eq(payrollRunPeople.runId, runId), eq(payrollRunPeople.personId, director)));
    expect(row).toEqual({ status: 'blocked', input: null, result: null });
    await expect(
      as(preparer, (s) => getPersonSheet(s, { runId, personId: director })),
    ).rejects.toThrow('errors.payrollRun.noResult');
    await expect(as(preparer, (s) => sendForVerification(s, { runId }))).rejects.toThrow(
      'errors.payrollRun.blockingChecks',
    );

    expect(await computeAs(preparer)).toEqual([]);
    expect(await blocking()).toEqual([]);
  });

  it('holds the run for a held person too: a hold is released later with no tax worked out', async () => {
    const director = team.fx.persons.director;
    const hold = await as(preparer, (s) =>
      requestHold(s, { runId, personId: director, reason: 'An invented reason for the test.' }),
    );
    const [approval] = await db()
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, 'payroll.hold'),
          eq(approvalRequests.entityId, hold.id),
        ),
      );
    await as(team.reviewer, (s) =>
      approveRequest(s, approval!.id, { comment: null }, { now: clock }),
    );
    expect(await computeAs(preparer)).toEqual([]);
    const checks = () => as(preparer, (s) => runChecks(s, { runId }));
    expect(await blocking()).toEqual([]);

    // The real source, asked for the held person alone as someone the database refuses.
    const refused = ofAnotherEntity.userId!;
    registerTaxDeclarationSource({
      ...declarationSource,
      declarationFor: async (s, query) => {
        if (query.personId !== director) return declarationSource.declarationFor(s, query);
        const asUser = (userId: string) =>
          s.tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
        await asUser(refused);
        const answer = await declarationSource.declarationFor(s, query);
        await asUser(s.actor.userId!);
        return answer;
      },
    });
    expect(await computeAs(preparer)).toEqual([director]);
    const after = await checks();
    expect(after.checks.find((c) => c.key === 'engine_blocked')!.items).toEqual([
      expect.objectContaining({
        personName: team.fx.names.director,
        detail: 'DECLARATION_WITHHELD',
      }),
    ]);
    await expect(as(preparer, (s) => sendForVerification(s, { runId }))).rejects.toThrow(
      'errors.payrollRun.blockingChecks',
    );
    registerTaxDeclarationsModule();
    expect(await computeAs(preparer)).toEqual([]);
    expect(await blocking()).toEqual([]);
  });

  it('stops reading once the run is gone', async () => {
    await as(preparer, (s) => cancelRun(s, { runId }));
    expect(await payRows(ofEntity, team.fx.persons.director)).toEqual([]);
  });

  it('reads a former employee’s declaration for the preparer who pays them after exit', async () => {
    const leaver = team.fx.persons.bala;
    // Gone at the end of August: a former employee by September.
    await db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`
        update employments set end_date = '2026-08-31'
         where person_id = ${leaver}::uuid and end_date is null`);
    });
    registerFormerPaymentCheck('tax-test', async () => new Map());
    const regular = async (month: string) => {
      runId = (
        await as(preparer, (s) =>
          createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month }),
        )
      ).id;
      expect(await computeAs(preparer)).toEqual([]);
      await as(preparer, (s) => sendForVerification(s, { runId }));
      const flagged = (await as(verifier, (s) => getVariance(s, { runId }))).people
        .filter((x) => x.flagged)
        .map((x) => x.personId);
      if (flagged.length) await as(verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
      await as(verifier, (s) => verifyRun(s, { runId }));
      await as(team.reviewer, (s) => approveRun(s, { runId }));
      await as(preparer, (s) => lockRun(s, { runId }));
    };
    await regular('2026-08');
    await regular('2026-09');
    runId = (
      await as(preparer, (s) =>
        createRun(s, {
          payGroupId: team.payGroupId,
          kind: 'supplementary',
          month: '2026-09',
          label: 'After exit',
          payDate: '2026-09-28',
        }),
      )
    ).id;
    expect(await payRows(ofEntity, leaver)).toEqual([]);
    await as(ofEntity, (s) => addFormerEmployees(s, { runId, personIds: [leaver] }));
    const row = async () =>
      (
        await db()
          .select({
            mode: payrollRunPeople.mode,
            afterExit: payrollRunPeople.afterExit,
            status: payrollRunPeople.resultStatus,
            codes: payrollRunPeople.issueCodes,
          })
          .from(payrollRunPeople)
          .where(and(eq(payrollRunPeople.runId, runId), eq(payrollRunPeople.personId, leaver)))
      )[0];
    // The row is there, and not a release, before anything is computed.
    expect(await row()).toMatchObject({ mode: 'one_off', afterExit: true });
    expect(await payRows(ofEntity, leaver)).toEqual(['allowed', 'version']);
    // Something to pay: an award earned before they left.
    const award = (await as(preparer, (s) => listAdjustmentTypes(s))).find(
      (x) => x.key === 'spot_award',
    )!.id;
    const asked = await as(preparer, (s) =>
      requestAdjustment(s, {
        runId,
        personId: leaver,
        typeId: award,
        amount: '5000000',
        reason: 'An invented award for the test.',
      }),
    );
    const [approval] = await db()
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, 'payroll.adjustment'),
          eq(approvalRequests.entityId, asked.id),
        ),
      );
    await as(team.reviewer, (s) =>
      approveRequest(s, approval!.id, { comment: null }, { now: clock }),
    );
    expect(await computeAs(ofEntity)).toEqual([]);
    const computed = (await row())!;
    expect(computed.status, JSON.stringify(computed.codes)).toBe('ok');
    const sheet = await as(preparer, (s) => getPersonSheet(s, { runId, personId: leaver }));
    const old = sheet.tax!.regimes.find((r) => r.regime === 'old')!;
    expect(old.lines.find((l) => l.key === 'deduction.investments')?.amount).toBe('15000000');
    expect(await computeAs(ofAnotherEntity)).toContain(leaver);
    expect((await row())!.status).toBe('blocked');
  });
});
