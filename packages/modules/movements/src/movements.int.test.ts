import { and, eq, isNull, sql } from '@solarhr/db/orm';
import {
  auditLog,
  contributionSettings,
  documents,
  employmentDetails,
  employments,
  movementLetters,
  movements,
  notifications,
  payAssignments,
  positionChangeRequests,
  positionVersions,
  probationPeriods,
} from '@solarhr/db';
import {
  approveRequest,
  NotFoundError,
  withScope,
  type Actor,
  type ScopedSession,
  withdrawRequest,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import { listDocuments } from '@solarhr/core/documents';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { simplePdf } from '@solarhr/module-joining';
import { continuousServiceStarts, orgChartAsOf, startEmployment } from '@solarhr/module-org';
import {
  careerTimeline,
  celebrations,
  issueEmployeeCode,
  issueMissingEmployeeCodes,
  listDirectory,
} from '@solarhr/module-people';
import { employmentFactsList } from '@solarhr/module-compensation';
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
import { personFacts } from '@solarhr/module-leave';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  listMovements,
  markPayRevisionHandled,
  movementOptions,
  myMovements,
  pendingPayRevisions,
  proposeMovement,
  runDueMovements,
  runMovementLetters,
  signMovementLetter,
  type MovementInput,
} from './index';
import { seedMovementsForTest } from './testing';

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('movements (database)', () => {
  let t: Awaited<ReturnType<typeof createSeededTestDatabase>>;
  let storage: TestObjectStore;
  let hrAdmin: Actor;
  let hrExec: Actor;

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const seat = (code: string) => t.id(`position:${code}`);
  const person = (code: string) => t.id(`person:${code}`);
  const today = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const inDays = (n: number) =>
    new Date(Date.parse(`${today()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const version = async (positionId: string) => {
    const [row] = await t.client.db
      .select()
      .from(positionVersions)
      .where(
        and(eq(positionVersions.positionId, positionId), isNull(positionVersions.effectiveTo)),
      );
    return row!;
  };
  const approve = async (input: MovementInput, by: Actor = hrExec) => {
    const proposed = await as(by, (s) => proposeMovement(s, input));
    await as(hrAdmin, (s) => approveRequest(s, proposed.approvalRequestId));
    return proposed;
  };

  /** A vacant seat of a department, in a legal entity. */
  const vacantSeat = async (id: string, code: string, department: string, entity: string) => {
    await t.client.db.execute(
      sql`insert into positions (id, org_id, code) values (${id}, ${t.orgId}, ${code})`,
    );
    await t.client.db.execute(sql`
      insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id)
      select d.org_id, ${id}, '2024-04-01', 'active', 'Quality Engineer', d.id, g.id, le.id
        from departments d, grades g, legal_entities le
       where d.org_id = ${t.orgId} and d.code = ${department} and g.org_id = d.org_id and g.code = 'L5'
         and le.org_id = d.org_id and le.code = ${entity}`);
  };
  const QA_SEAT = '00000000-0000-4000-8000-00000000a001';
  const QA_SEAT_2 = '00000000-0000-4000-8000-00000000a002';

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    await seedCompensationForTest(t);
    await seedMovementsForTest(t);
    await seedPeopleRequests(t.client.db, t.orgId);
    await vacantSeat(QA_SEAT, 'MOV-QA-1', 'QA', 'DHE');
    await vacantSeat(QA_SEAT_2, 'MOV-QA-2', 'QA', 'DHE');
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
  });

  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  it('applies a promotion approved for today, and the timeline shows it', async () => {
    const payBefore = await t.client.db.select().from(payAssignments);
    // Lakshmi, Design Engineer L5, POS-0007.
    const options = await as(hrExec, (s) => movementOptions(s, { personId: person('POS-0007') }));
    const grade = options.grades.find((g) => g.name === 'L4')!;
    const input: MovementInput = {
      personId: person('POS-0007'),
      kind: 'promotion',
      effectiveOn: today(),
      changes: { gradeId: grade.id, title: 'Senior Design Engineer II' },
      payRevision: true,
      reason: 'Led the rooftop design work this year',
    };
    const proposed = await as(hrExec, (s) => proposeMovement(s, input));
    // The proposer cannot approve; nothing changes until a second person does.
    await expect(
      as(hrExec, (s) => approveRequest(s, proposed.approvalRequestId)),
    ).rejects.toThrow();
    expect((await version(seat('POS-0007'))).title).toBe('Design Engineer');
    await as(hrAdmin, (s) => approveRequest(s, proposed.approvalRequestId));

    const [row] = await t.client.db.select().from(movements).where(eq(movements.id, proposed.id));
    expect(row).toMatchObject({ status: 'applied', approvedBy: hrAdmin.userId });
    expect(await version(seat('POS-0007'))).toMatchObject({
      title: 'Senior Design Engineer II',
      gradeId: grade.id,
      effectiveFrom: today(),
    });
    const timeline = await as(hrAdmin, (s) => careerTimeline(s, person('POS-0007')));
    expect(timeline.find((e) => e.source === 'movements')).toMatchObject({
      kind: 'promotion',
      date: today(),
      to: 'Senior Design Engineer II · L4',
    });
    expect(timeline.map((e) => e.kind)).toContain('grade');
    // The seat values were written by an approved position change, the organisation's own path.
    const [change] = await t.client.db
      .select()
      .from(positionChangeRequests)
      .where(eq(positionChangeRequests.id, row!.changeRequestId!));
    expect(change).toMatchObject({ status: 'approved', createdBy: hrExec.userId });
    // Pay is untouched: only a marker for the salary revision package.
    expect(await t.client.db.select().from(payAssignments)).toEqual(payBefore);
    const markers = await as(await t.actor('payroll'), (s) => pendingPayRevisions(s));
    expect(markers).toHaveLength(1);
    await as(await t.actor('payroll'), (s) =>
      markPayRevisionHandled(s, markers[0]!.id, 'Revision REV-1'),
    );
    expect(await as(hrAdmin, (s) => pendingPayRevisions(s))).toEqual([]);
    const audit = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'movements.move.apply'));
    expect(audit).toHaveLength(1);
  });

  it('makes the letter, files it on the person and takes their signature', async () => {
    const renderer = {
      fontCss: '',
      render: async () => Buffer.from(simplePdf('Test letter', ['An invented letter.'])),
    };
    const first = await runMovementLetters(t.client.db, { renderer, store: storage.store });
    expect(first).toEqual({ ready: 1, waiting: 0, failed: 0 });
    const [letter] = await t.client.db.select().from(movementLetters);
    const [doc] = await t.client.db
      .select()
      .from(documents)
      .where(eq(documents.id, letter!.documentId!));
    expect(doc).toMatchObject({
      ownerEntityType: 'people.person',
      ownerEntityId: person('POS-0007'),
    });
    expect(letter!.signingRequestId).not.toBeNull();
  });

  /** Everything that hangs on an employment id, to prove a move leaves it alone. */
  const hangingOn = async (employmentId: string) => ({
    pay: await t.client.db
      .select()
      .from(payAssignments)
      .where(eq(payAssignments.employmentId, employmentId)),
    contributions: await t.client.db
      .select()
      .from(contributionSettings)
      .where(eq(contributionSettings.employmentId, employmentId)),
    details: await t.client.db
      .select()
      .from(employmentDetails)
      .where(eq(employmentDetails.employmentId, employmentId)),
    probation: await t.client.db
      .select()
      .from(probationPeriods)
      .where(eq(probationPeriods.employmentId, employmentId)),
  });
  const rowsOfPerson = (code: string) =>
    t.client.db
      .select()
      .from(employments)
      .where(eq(employments.personId, person(code)));
  const chartNode = async (asOf: string, positionId: string) =>
    (await as(hrAdmin, (s) => orgChartAsOf(s, { asOf }))).nodes.find((n) => n.id === positionId)!;
  const departmentOnly = async (code: string): Promise<Actor> => ({
    ...(await t.actor('manager')),
    grants: [
      {
        permission: 'people.profile.read',
        scopeType: 'department',
        scopeRef: t.id(`department:${code}`),
        departmentIds: [t.id(`department:${code}`)],
        roleKey: 'test',
      },
    ],
  });

  it('moves the same employment to another seat, leaving pay, code and probation alone', async () => {
    // Sameer (Engineering, POS-0005, with one report seat) moves to a vacant Quality seat today.
    const employmentId = t.id('employment:POS-0005');
    await as(hrAdmin, (s) => issueEmployeeCode(s, employmentId));
    await t.client.db.execute(sql`
      insert into joining_probation_periods (org_id, employment_id, person_id, start_date, end_date, effective_from, source)
      values (${t.orgId}, ${employmentId}, ${person('POS-0005')}, '2024-04-01', '2024-09-30', '2024-04-01', 'conversion')`);
    const before = await hangingOn(employmentId);
    expect(before.pay.length).toBeGreaterThan(0);
    expect(before.probation).toHaveLength(1);
    const [original] = await rowsOfPerson('POS-0005');
    const yesterday = inDays(-1);

    const input: MovementInput = {
      personId: person('POS-0005'),
      kind: 'transfer',
      effectiveOn: today(),
      toPositionId: QA_SEAT,
      teamHandling: 'reassign',
      teamToPersonId: person('POS-0004'),
      reason: 'Moving to build the quality team',
    };
    await expect(
      as(hrExec, (s) => proposeMovement(s, { ...input, teamHandling: null })),
    ).rejects.toMatchObject({ code: 'errors.movements.teamRequired' });
    await approve(input);

    // One live row, the same id; the old seat is a closed row that names it.
    const rows = await rowsOfPerson('POS-0005');
    expect(rows).toHaveLength(2);
    const live = rows.find((r) => r.id === employmentId)!;
    const past = rows.find((r) => r.id !== employmentId)!;
    expect(live).toMatchObject({ positionId: QA_SEAT, startDate: today(), endDate: null });
    expect(past).toMatchObject({
      positionId: seat('POS-0005'),
      startDate: original!.startDate,
      endDate: yesterday,
      continuedByEmploymentId: employmentId,
    });
    expect(past.endReason).toMatch(/^Transferred: /);
    expect(await hangingOn(employmentId)).toEqual(before);
    expect(
      (await continuousServiceStarts(t.client.db, t.orgId, [employmentId])).get(employmentId),
    ).toBe(original!.startDate);
    // The closed row is not a second employment to give a code to.
    const issued = await as(hrAdmin, (s) => issueMissingEmployeeCodes(s));
    expect(issued.issued.map((i) => JSON.stringify(i)).join()).not.toContain(past.id);

    // History at a past date shows the old holder and seat; from today the seat is vacant.
    expect(await chartNode(yesterday, seat('POS-0005'))).toMatchObject({
      vacant: false,
      holderName: 'Sameer Demo-Patil',
    });
    expect(await chartNode(yesterday, QA_SEAT)).toMatchObject({ vacant: true });
    expect(await chartNode(today(), seat('POS-0005'))).toMatchObject({
      vacant: true,
      holderName: null,
    });
    expect(await chartNode(today(), QA_SEAT)).toMatchObject({ holderName: 'Sameer Demo-Patil' });

    // The team's seat now reports to the named person's seat; its old line stays in history.
    expect((await version(seat('POS-0006'))).reportsToPositionId).toBe(seat('POS-0004'));
    expect(
      await t.client.db
        .select()
        .from(positionVersions)
        .where(eq(positionVersions.positionId, seat('POS-0006'))),
    ).toHaveLength(2);

    // Who may see the person follows the new department.
    const names = async (actor: Actor) =>
      (await as(actor, (s) => listDirectory(s, {}))).map((r) => r.fullName);
    expect(await names(await departmentOnly('QA'))).toContain('Sameer Demo-Patil');
    expect(await names(await departmentOnly('ENG'))).not.toContain('Sameer Demo-Patil');

    const timeline = await as(hrAdmin, (s) => careerTimeline(s, person('POS-0005')));
    expect(timeline.filter((e) => e.kind === 'joined')).toHaveLength(1);
    expect(timeline.filter((e) => e.kind === 'exited')).toHaveLength(0);
    expect(timeline.map((e) => e.kind)).toEqual(expect.arrayContaining(['position', 'transfer']));
  });

  it('reads the start of service, not the move date, wherever service matters', async () => {
    const employmentId = t.id('employment:POS-0005');
    const [past] = await t.client.db
      .select()
      .from(employments)
      .where(eq(employments.continuedByEmploymentId, employmentId));
    const since = past!.startDate;
    const factsOn = async (asOf: string) =>
      (await as(hrAdmin, (s) => employmentFactsList(s, asOf, 'compensation.pay.read'))).filter(
        (f) => f.personId === person('POS-0005'),
      );
    // Pay sees one employment, from the first day; before the move it sees the old seat.
    const now = await factsOn(today());
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({ employmentId, startDate: since, positionId: QA_SEAT });
    expect((await factsOn(inDays(-1)))[0]).toMatchObject({
      employmentId,
      positionId: seat('POS-0005'),
    });
    // Leave counts service from the first day even where no date of joining was ever recorded.
    await t.client.db
      .update(employmentDetails)
      .set({ dateOfJoining: null })
      .where(eq(employmentDetails.employmentId, employmentId));
    for (const asOf of [today(), inDays(-1)]) {
      const leave = await as(hrAdmin, (s) => personFacts(s, [person('POS-0005')], asOf));
      expect(leave.get(person('POS-0005'))).toMatchObject({ joinDate: since, exitDate: null });
    }
    const directory = await as(hrAdmin, (s) => celebrations(s));
    expect(directory.joiners.map((j) => j.personId)).not.toContain(person('POS-0005'));
  });

  it('counts a vacated seat as held up to the day it was left', async () => {
    const into = (effectiveOn: string): MovementInput => ({
      personId: person('POS-0009'),
      kind: 'transfer',
      effectiveOn,
      toPositionId: seat('POS-0005'),
      reason: 'Taking over the seat just left',
    });
    // The holder moved out today, so yesterday it was still theirs.
    await expect(as(hrExec, (s) => proposeMovement(s, into(inDays(-1))))).rejects.toMatchObject({
      code: 'errors.movements.seatHeld',
    });
    const free = await as(hrExec, (s) => proposeMovement(s, into(today())));
    await as(hrExec, (s) => withdrawRequest(s, free.approvalRequestId));
  });

  it('keeps one holder to a seat, and lets the vacated seat be filled', async () => {
    const intruder = t.client.db.insert(employments).values({
      orgId: t.orgId,
      personId: person('POS-0009'),
      positionId: QA_SEAT,
      startDate: today(),
    });
    await expect(intruder).rejects.toMatchObject({
      cause: { message: expect.stringContaining('already has a holder') },
    });
    const [past] = await t.client.db
      .select()
      .from(employments)
      .where(eq(employments.continuedByEmploymentId, t.id('employment:POS-0005')));
    // The closed period is history: not even the database owner rewrites it.
    await expect(
      t.client.db.update(employments).set({ endDate: today() }).where(eq(employments.id, past!.id)),
    ).rejects.toThrow();
    const [joiner] = await t.client.db
      .execute<{ id: string }>(
        sql`
      insert into people (org_id, full_name) values (${t.orgId}, 'Nila Demo-Newcomer') returning id`,
      )
      .then((r) => r.rows);
    await as(await t.actor('admin'), (s) =>
      startEmployment(s, {
        personId: joiner!.id,
        positionId: seat('POS-0005'),
        startDate: today(),
      }),
    );
    expect(await chartNode(today(), seat('POS-0005'))).toMatchObject({
      holderName: 'Nila Demo-Newcomer',
    });
  });

  it('applies a future-dated move on its date and not before', async () => {
    const input: MovementInput = {
      personId: person('POS-0009'),
      kind: 'transfer',
      effectiveOn: inDays(30),
      toPositionId: QA_SEAT_2,
      reason: 'Moving to look after quality costs',
    };
    const proposed = await approve(input);
    const [row] = await t.client.db.select().from(movements).where(eq(movements.id, proposed.id));
    expect(row!.status).toBe('scheduled');
    expect(await runDueMovements(t.client.db)).toEqual({ applied: 0, failed: 0 });
    expect(await rowsOfPerson('POS-0009')).toHaveLength(1);
    const on = new Date(`${inDays(30)}T00:10:00+05:30`);
    expect(await runDueMovements(t.client.db, { now: on })).toEqual({ applied: 1, failed: 0 });
    expect(await runDueMovements(t.client.db, { now: on })).toEqual({ applied: 0, failed: 0 });
    const rows = await rowsOfPerson('POS-0009');
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === t.id('employment:POS-0009'))).toMatchObject({
      positionId: QA_SEAT_2,
      startDate: inDays(30),
    });
  });

  it('refuses a move to another legal entity, saying so', async () => {
    // POS-0013 is a vacant seat of the other legal entity.
    const attempt = (by: Actor) =>
      as(by, (s) =>
        proposeMovement(s, {
          personId: person('POS-0004'),
          kind: 'transfer',
          effectiveOn: today(),
          toPositionId: seat('POS-0013'),
          teamHandling: 'stay',
          reason: 'To the projects company',
        }),
      );
    await expect(attempt(hrAdmin)).rejects.toMatchObject({
      code: 'errors.movements.otherEmployer',
    });
    // The HR executive's scope is one company: a seat of the other one is simply not there.
    await expect(attempt(hrExec)).rejects.toBeInstanceOf(NotFoundError);
    const options = await as(hrExec, (s) => movementOptions(s, { personId: person('POS-0004') }));
    expect(options.vacantSeats.map((v) => v.positionId)).not.toContain(seat('POS-0013'));
  });

  it('shows the person their own move and the letter notice', async () => {
    const lakshmi = await t.actor('interviewer');
    const mine = await as(lakshmi, (s) => myMovements(s));
    expect(mine.map((m) => m.kind)).toEqual(['promotion']);
    const told = await t.client.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, lakshmi.userId!));
    expect(told.map((n) => n.eventKey)).toEqual(
      expect.arrayContaining(['movements.move.applied', 'movements.letter.ready']),
    );
    await expect(
      as(await t.actor('employee'), (s) =>
        signMovementLetter(s, {
          movementId: mine[0]!.id,
          method: 'typed',
          typedName: 'Not Lakshmi',
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    // Unsigned, the letter is not yet the person's own document; HR sees it on the person.
    // Lakshmi as an employee reading her own documents (the self scope of the employee role).
    const ownReader: Actor = {
      ...lakshmi,
      grants: [
        {
          permission: 'documents.document.read',
          scopeType: 'self',
          scopeRef: null,
          departmentIds: [],
          roleKey: 'employee',
        },
      ],
    };
    const letterTitles = async (actor: Actor) =>
      (
        await as(actor, (s) =>
          listDocuments(s, {
            ownerEntityType: 'people.person',
            ownerEntityId: person('POS-0007'),
            typeKey: 'movement_letter',
          }),
        )
      ).map((d) => d.document.title);
    expect(await letterTitles(ownReader)).toEqual([]);
    expect(await letterTitles(hrAdmin)).toEqual(['Promotion letter']);
    await as(lakshmi, (s) =>
      signMovementLetter(
        s,
        { movementId: mine[0]!.id, method: 'typed', typedName: 'Lakshmi Demo-Menon' },
        { store: storage.store },
      ),
    );
    expect((await as(lakshmi, (s) => myMovements(s)))[0]!.letter).toBe('acknowledged');
    // Signed: now in their own documents.
    expect(await letterTitles(ownReader)).toEqual(['Promotion letter']);
  });

  it('keeps moves of other departments out of a department-scoped view', async () => {
    const sales: Actor = {
      ...(await t.actor('manager')),
      grants: ['movements.move.read', 'movements.move.propose'].map((permission) => ({
        permission,
        scopeType: 'department' as const,
        scopeRef: t.id('department:SALES'),
        departmentIds: [t.id('department:SALES')],
        roleKey: 'test',
      })),
    };
    expect((await as(sales, (s) => listMovements(s))).rows).toEqual([]);
    await expect(
      as(sales, (s) => movementOptions(s, { personId: person('POS-0007') })),
    ).rejects.toBeInstanceOf(NotFoundError);
    // Three applied above, and the one withdrawn from the vacated seat.
    expect((await as(hrAdmin, (s) => listMovements(s))).rows).toHaveLength(4);
  });

  it('lets a manager propose for their line only, and nobody move themselves', async () => {
    const manager = await t.actor('manager');
    await expect(
      as(manager, (s) => movementOptions(s, { personId: person('POS-0009') })),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      as(hrExec, (s) => movementOptions(s, { personId: person('POS-0003') })),
    ).rejects.toMatchObject({ code: 'errors.movements.ownMove' });
  });
});
