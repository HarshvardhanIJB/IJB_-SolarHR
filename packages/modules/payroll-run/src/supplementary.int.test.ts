import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  absenceCases,
  absencePayChoices,
  approvalRequests,
  departments,
  employments,
} from '@solarhr/db';
import { and, eq, ne, sql } from '@solarhr/db/orm';
import { setPayrollRunClockOverride } from './clock';
import { SALARY_DAYS_WORKED } from './constants';
import {
  addOneOffPeople,
  approveRun,
  cancelRun,
  createPayGroup,
  createRun,
  excludePerson,
  getPersonSheet,
  getRun,
  getVariance,
  includePerson,
  listAdjustmentTypes,
  listRunPeople,
  lockRun,
  markReviewed,
  monthsStillUnpaid,
  paidDaysFor,
  queueCompute,
  requestAdjustment,
  runChecks,
  runComputeSweep,
  sendForVerification,
  verifyRun,
} from './index';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from './testing';

/*
 * HR leaves two people out of August's regular run; a third has an approved choice, on their absence
 * case, to be left out of August; and Asha's joining is not on record when the run is made. A
 * supplementary run of August takes Asha in by itself, and lists the other three as left out, with
 * why and who decided, until HR includes one.
 */

const gate = await databaseTestGate();
const clock = new Date(zonedMs('2026-09-28', '10:00', 'Asia/Kolkata'));
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

describe.skipIf(!gate.available)('who a supplementary run pays (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);

  const open = async (kind: 'regular' | 'supplementary', label?: string) =>
    (
      await as(preparer, (s) =>
        createRun(s, {
          payGroupId: team.payGroupId,
          kind,
          month: '2026-08',
          ...(label ? { label } : {}),
        }),
      )
    ).id;

  const rows = async (runId: string) =>
    (await as(preparer, (s) => listRunPeople(s, { runId }))).map((r) => ({
      personId: r.personId,
      state: r.state,
      reason: r.reason,
      net: r.net,
    }));

  const compute = async (runId: string) => {
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
  };
  const states = async (runId: string) =>
    (await rows(runId)).map((r) => [r.personId, r.state]).sort();

  async function finish(runId: string): Promise<void> {
    await compute(runId);
    await as(preparer, (s) => sendForVerification(s, { runId }));
    const variance = await as(verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    await as(verifier, (s) => verifyRun(s, { runId }));
    await as(team.reviewer, (s) => approveRun(s, { runId }));
    await as(preparer, (s) => lockRun(s, { runId }));
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WSU', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WSU' });
    const staff = (name: string) =>
      createCompStaff(t, { name, roleKey: 'payroll' }).then((x) => x.actor());
    preparer = await staff('Prita Preparer Demo-Supp');
    verifier = await staff('Varsha Verifier Demo-Supp');
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    // Asha and Head are not there when August is run: their joining is not yet on record.
    const late = [team.employments.asha, team.employments.head];
    const starts = await db()
      .select({ id: employments.id, start: employments.startDate })
      .from(employments)
      .where(sql`${employments.id} in (${late[0]}, ${late[1]})`);
    for (const id of late)
      await db().update(employments).set({ startDate: '2026-09-01' }).where(eq(employments.id, id));
    const regular = await open('regular');
    for (const [key, reason] of [
      ['bala', 'Unpaid on purpose for the test.'],
      ['dev', 'Papers awaited for the test.'],
    ] as const)
      await as(preparer, (s) =>
        excludePerson(s, { runId: regular, personId: team.fx.persons[key], reason }),
      );
    await finish(regular);
    for (const { id, start } of starts)
      await db().update(employments).set({ startDate: start }).where(eq(employments.id, id));
    // Head is kept out of August by the approved choice on an absence case.
    const [absence] = await db()
      .insert(absenceCases)
      .values({
        orgId: t.orgId,
        personId: team.fx.persons.head,
        employmentId: team.employments.head,
        source: 'manual',
        openedOn: '2026-08-20',
        lastAttendedOn: '2026-08-05',
        absentFrom: '2026-08-06',
        noticePlan: [],
        policyVersionId: 'test',
        terms: {} as never,
      })
      .returning({ id: absenceCases.id });
    await db().insert(absencePayChoices).values({
      orgId: t.orgId,
      caseId: absence!.id,
      personId: team.fx.persons.head,
      month: '2026-08-01',
      choice: 'leave_out',
      reason: 'Not heard from.',
      status: 'approved',
      decidedBy: team.reviewer.userId,
    });
  }, 900_000);

  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('takes in whoever was not there, lists whoever was left out on purpose, and pays in rupees', async () => {
    const { asha, bala, dev, head } = team.fx.persons;
    const first = await open('supplementary', 'August, the person whose papers came');
    expect(await states(first)).toEqual(
      [
        [asha, 'included'],
        [bala, 'excluded'],
        [dev, 'excluded'],
        [head, 'excluded'],
      ].sort(),
    );
    const listed = await rows(first);
    const why = (personId: string) => listed.find((r) => r.personId === personId)!.reason;
    expect(why(bala)).toMatch(
      /^Left out of the regular run by .+: Unpaid on purpose for the test\.$/,
    );
    // A payroll reader is told that a case left him out and who decided; what HR wrote with the
    // choice is for someone who may read absence cases.
    expect(why(head)).toMatch(/^Left out by an absence case, approved by [^:]+$/);
    const absenceReader: Actor = {
      ...preparer,
      grants: [
        ...preparer.grants,
        {
          permission: 'offboarding.absence.read',
          scopeType: 'all',
          scopeRef: null,
          departmentIds: [],
          roleKey: 'test',
        },
      ],
    };
    const told = await as(absenceReader, (s) => listRunPeople(s, { runId: first }));
    expect(told.find((r) => r.personId === head)!.reason).toMatch(
      /^Left out by an absence case, approved by [^:]+: Not heard from\.$/,
    );

    // Whoever verifies or approves is told whom the month still owes and this run leaves out.
    const named = async (key: 'left_unpaid' | 'left_out_paid') =>
      (await as(preparer, (s) => runChecks(s, { runId: first }))).checks
        .find((c) => c.key === key)
        ?.items.map((i) => i.personId)
        .sort();
    expect(await named('left_unpaid')).toEqual([bala, dev, head].sort());
    await as(preparer, (s) => includePerson(s, { runId: first, personId: dev }));
    expect(await named('left_unpaid')).toEqual([bala, head].sort());
    // Included by HR is HR's decision: nothing warns about it.
    expect(await named('left_out_paid')).toBeUndefined();
    // Calculated, then Asha is left out in another draft of the month: this one is out of date,
    // and stays so when that draft is given up.
    await compute(first);
    const outOfDate = async () =>
      (await as(preparer, (s) => getRun(s, { runId: first }))).stale.map((x) => [
        x.reason,
        x.people.map((q) => q.id),
      ]);
    expect(await outOfDate()).toEqual([]);
    const beside = await open('supplementary', 'August, a draft beside it');
    await as(preparer, (s) =>
      excludePerson(s, { runId: beside, personId: asha, reason: 'Bank details to be confirmed.' }),
    );
    expect(await outOfDate()).toContainEqual(['left_out_since', [asha]]);
    await as(preparer, (s) => cancelRun(s, { runId: beside }));
    expect(await outOfDate()).toContainEqual(['left_out_since', [asha]]);
    // Asha would be paid by it; HR takes her out by hand.
    await as(preparer, (s) =>
      excludePerson(s, { runId: first, personId: asha, reason: 'Bank details to be confirmed.' }),
    );
    await finish(first);

    // A full August is a twelfth of the year's pay, less provident fund on the ₹15,000 ceiling
    // (₹1,800) and professional tax (₹200): Dev ₹6,00,000 a year, Asha ₹7,20,000.
    const totals = async (runId: string, personId: string) =>
      (await as(preparer, (s) => getPersonSheet(s, { runId, personId }))).totals;
    const runTotals = async (runId: string) =>
      (await as(preparer, (s) => getRun(s, { runId }))).totals;
    expect(await totals(first, dev)).toMatchObject({ gross: '5000000', net: '4800000' });
    expect(await runTotals(first)).toMatchObject({ gross: '5000000', net: '4800000' });

    // Once locked the checks are gone from the screen: the payroll home still says who is owed.
    // Who is to be paid, and apart from them who an absence case keeps out.
    const owed = await as(preparer, (s) => monthsStillUnpaid(s, { now: clock }));
    expect(
      owed.map((m) => [
        m.periodFrom,
        m.runId,
        m.people.map((x) => x.id).sort(),
        m.absent.map((x) => x.id),
      ]),
    ).toEqual([['2026-08-01', first, [asha, bala].sort(), [head]]]);

    // Taken out of a supplementary run is left out of the month: the next run does not pay her by
    // itself.
    const second = await open('supplementary', 'August, again');
    expect(await states(second)).toEqual(
      [
        [asha, 'excluded'],
        [bala, 'excluded'],
        [head, 'excluded'],
      ].sort(),
    );
    expect((await rows(second)).find((r) => r.personId === asha)!.reason).toMatch(
      /^Left out of a supplementary run by .+: Bank details to be confirmed\.$/,
    );
    await as(preparer, (s) => includePerson(s, { runId: second, personId: asha }));
    await finish(second);
    expect(await totals(second, asha)).toMatchObject({ gross: '6000000', net: '5800000' });
    expect(await runTotals(second)).toMatchObject({ gross: '6000000', net: '5800000' });
  }, 900_000);

  it('takes no notice of an include in a run that was given up, and lets the last decision stand', async () => {
    const { bala } = team.fx.persons;
    const draft = await open('supplementary', 'August, a draft given up');
    await as(preparer, (s) => includePerson(s, { runId: draft, personId: bala }));
    await as(preparer, (s) => cancelRun(s, { runId: draft }));
    const next = await open('supplementary', 'August, after that draft');
    expect(await states(next)).toContainEqual([bala, 'excluded']);
    // Included and left out again: the last thing decided stands.
    await as(preparer, (s) => includePerson(s, { runId: next, personId: bala }));
    await as(preparer, (s) =>
      excludePerson(s, { runId: next, personId: bala, reason: 'Still waiting on the papers.' }),
    );
    const third = await open('supplementary', 'August, once more');
    expect((await rows(third)).find((r) => r.personId === bala)).toMatchObject({
      state: 'excluded',
      reason: expect.stringContaining('Still waiting on the papers.'),
    });
    for (const runId of [next, third]) await as(preparer, (s) => cancelRun(s, { runId }));
  }, 900_000);

  it('refuses a one-off it cannot add, and says which way it is done', async () => {
    const { asha, bala } = team.fx.persons;
    const run = await open('supplementary', 'August, one-offs');
    const add = (personId: string) =>
      as(preparer, (s) => addOneOffPeople(s, { runId: run, personIds: [personId] }));
    // Listed as left out and still owed.
    await expect(add(bala)).rejects.toMatchObject({
      code: 'errors.payrollRun.oneOffLeftOut',
      refusedNames: [team.fx.names.bala],
    });
    expect(await add(asha)).toBe(1);
    await expect(add(asha)).rejects.toMatchObject({ code: 'errors.payrollRun.oneOffAlreadyIn' });
    await expect(add('00000000-0000-4000-8000-000000000009')).rejects.toMatchObject({
      code: 'errors.payrollRun.oneOffNotMember',
    });
    await as(preparer, (s) => cancelRun(s, { runId: run }));
  }, 900_000);

  it('pays someone already paid the difference as days worked, and nobody left out with it', async () => {
    const { asha, bala } = team.fx.persons;
    const run = await open('supplementary', 'August, days worked and not paid');
    // The regular run paid Asha, so she is added by hand; Bala is owed the month and listed.
    expect((await rows(run)).map((r) => r.personId)).not.toContain(asha);
    expect(await as(preparer, (s) => addOneOffPeople(s, { runId: run, personIds: [asha] }))).toBe(
      1,
    );
    const type = (await as(preparer, (s) => listAdjustmentTypes(s))).find(
      (x) => x.key === SALARY_DAYS_WORKED.key,
    )!;
    // Beside the entry, the days the locked run already paid.
    expect(
      Number(await as(preparer, (s) => paidDaysFor(s, { runId: run, personId: asha }))),
    ).toBeGreaterThan(0);
    const entered = await as(preparer, (s) =>
      requestAdjustment(s, {
        runId: run,
        personId: asha,
        typeId: type.id,
        amount: '200000',
        reason: 'Days worked in August and not paid.',
      }),
    );
    const [request] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entered.id));
    await as(team.reviewer, (s) =>
      approveRequest(s, request!.id, { comment: null }, { now: clock }),
    );
    await finish(run);
    // ₹2,000 and nothing of the salary a second time.
    const sheet = await as(preparer, (s) => getPersonSheet(s, { runId: run, personId: asha }));
    expect(sheet.totals.gross).toBe('200000');
    const after = await rows(run);
    expect(after.filter((r) => r.state !== 'excluded').map((r) => r.personId)).toEqual([asha]);
    expect(after.find((r) => r.personId === bala)).toMatchObject({ state: 'excluded', net: null });

    // Bala is still owed the month and Asha is not listed for it.
    const next = await rows(await open('supplementary', 'August, after the difference'));
    expect(next).toContainEqual(expect.objectContaining({ personId: bala, state: 'excluded' }));
    expect(next.map((r) => r.personId)).not.toContain(asha);
  }, 900_000);

  it('finds a draft calculated before the rule out of date', async () => {
    const run = await open('supplementary', 'August, drafted before');
    await compute(run);
    // As a run calculated before the rule recorded it.
    await db().execute(
      sql`update payroll_runs set fingerprint = fingerprint - 'supplementaryRule' where id = ${run}::uuid`,
    );
    const view = await as(preparer, (s) => getRun(s, { runId: run }));
    expect(view.stale.map((x) => x.reason)).toContain('supplementary_rule_changed');
    // Such a draft had taken in whoever was left out, with nobody deciding it: it is named.
    const { bala } = team.fx.persons;
    await db().execute(
      sql`update payroll_run_people set state = 'included', reason = null
           where run_id = ${run}::uuid and person_id = ${bala}::uuid`,
    );
    const warned = (await as(preparer, (s) => runChecks(s, { runId: run }))).checks.find(
      (c) => c.key === 'left_out_paid',
    );
    expect(warned?.items.map((i) => i.personId)).toEqual([bala]);
  }, 900_000);

  // Last: its second group's run pays Bala August.
  it('says which pay group paid someone, rather than paying them twice', async () => {
    const { asha, bala, chetan, dev } = team.fx.persons;
    // A second group for the technicians. Its own August run pays Bala, whom the first left out.
    const other = await as(team.hr, (s) =>
      createPayGroup(s, {
        legalEntityId: team.fx.entityId,
        code: 'WSU-OTHER',
        name: 'WSU second payroll',
        settings: {
          effectiveFrom: '2026-01-01',
          payDate: { kind: 'last_day' },
          attendanceRule: 'period_ending_in_month',
          narrowing: { gradeCodes: ['L7'] },
        },
      }),
    );
    const openOther = async (kind: 'regular' | 'supplementary', label?: string) =>
      (
        await as(preparer, (s) =>
          createRun(s, {
            payGroupId: other.id,
            kind,
            month: '2026-08',
            ...(label ? { label } : {}),
          }),
        )
      ).id;
    const regular = await openOther('regular');
    for (const personId of [asha, chetan, dev])
      await as(preparer, (s) =>
        excludePerson(s, { runId: regular, personId, reason: 'Paid by the first group.' }),
      );
    await finish(regular);

    const second = await openOther('supplementary', 'The second group');
    const listed = await rows(second);
    for (const personId of [asha, chetan, dev])
      expect(listed.find((r) => r.personId === personId)).toMatchObject({
        state: 'excluded',
        reason: 'Paid by WSU monthly payroll for this month',
      });
    // Bala, paid by this group's own run, is not listed at all.
    expect(listed.map((r) => r.personId)).not.toContain(bala);
    expect(listed.filter((r) => r.state !== 'excluded')).toEqual([]);
    // Listed for being paid elsewhere, she cannot be added for a one-off here.
    await expect(
      as(preparer, (s) => addOneOffPeople(s, { runId: second, personIds: [asha] })),
    ).rejects.toMatchObject({ code: 'errors.payrollRun.oneOffPaidElsewhere' });
  }, 900_000);

  // After everything: it moves two seats to another department.
  it('locks a regular run whose only person is left out, so a supplementary run can follow', async () => {
    const { chetan, dev } = team.fx.persons;
    await closeAttendancePeriod(t, team, { from: '2026-08-26', to: '2026-09-25', now: clock });
    // A group of one: Dev's seat, and Chetan's (not yet on record), in another department.
    const [elsewhere] = await db()
      .select({ id: departments.id })
      .from(departments)
      .where(and(eq(departments.orgId, t.orgId), ne(departments.id, team.fx.departmentId)))
      .limit(1);
    const connection = await t.client.pool.connect();
    try {
      await connection.query('begin');
      await connection.query('set local session_replication_role = replica');
      await connection.query(
        'update position_versions set department_id = $1 where position_id in ($2, $3)',
        [elsewhere!.id, team.fx.seats.dev, team.fx.seats.chetan],
      );
      await connection.query('commit');
    } finally {
      connection.release();
    }
    const one = await as(team.hr, (s) =>
      createPayGroup(s, {
        legalEntityId: team.fx.entityId,
        code: 'WSU-ONE',
        name: 'WSU small payroll',
        settings: {
          effectiveFrom: '2026-01-01',
          payDate: { kind: 'last_day' },
          attendanceRule: 'period_ending_in_month',
          narrowing: { departmentIds: [elsewhere!.id] },
        },
      }),
    );
    const openOne = async (kind: 'regular' | 'supplementary', label?: string) =>
      (
        await as(preparer, (s) =>
          createRun(s, {
            payGroupId: one.id,
            kind,
            month: '2026-09',
            ...(label ? { label } : {}),
          }),
        )
      ).id;
    const job = team.employments.chetan;
    const [was] = await db()
      .select({ start: employments.startDate })
      .from(employments)
      .where(eq(employments.id, job));
    await db().update(employments).set({ startDate: '2026-10-01' }).where(eq(employments.id, job));
    const regular = await openOne('regular');
    expect(await states(regular)).toEqual([[dev, 'included']]);
    await as(preparer, (s) =>
      excludePerson(s, { runId: regular, personId: dev, reason: 'Settled separately this month.' }),
    );
    // Nobody left in it, and it locks all the same.
    await finish(regular);
    await db().update(employments).set({ startDate: was!.start }).where(eq(employments.id, job));

    // Still owed: Dev, left out, and Chetan, recorded after the run was made.
    const owed = (await as(preparer, (s) => monthsStillUnpaid(s, { now: clock }))).find(
      (m) => m.periodFrom === '2026-09-01',
    );
    expect(owed!.people.map((x) => x.id).sort()).toEqual([chetan, dev].sort());
    const next = await openOne('supplementary', 'September, after');
    expect(await states(next)).toEqual(
      [
        [chetan, 'included'],
        [dev, 'excluded'],
      ].sort(),
    );
    await as(preparer, (s) => includePerson(s, { runId: next, personId: dev }));
    await finish(next);
    expect((await rows(next)).every((r) => Number(r.net) > 0)).toBe(true);
  }, 900_000);
});
