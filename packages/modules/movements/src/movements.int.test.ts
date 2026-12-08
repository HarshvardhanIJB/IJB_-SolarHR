import { and, eq, isNull } from '@solarhr/db/orm';
import {
  auditLog,
  documents,
  employmentDetails,
  employments,
  movementLetters,
  movements,
  notifications,
  payAssignments,
  people,
  positionVersions,
} from '@solarhr/db';
import {
  approveRequest,
  NotFoundError,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { simplePdf } from '@solarhr/module-joining';
import { orgChartAsOf } from '@solarhr/module-org';
import { careerTimeline, issueEmployeeCode } from '@solarhr/module-people';
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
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

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    await seedMovementsForTest(t);
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
  });

  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  it('applies a promotion approved for today, and the timeline shows it', async () => {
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
    // Pay is untouched: only a marker for the salary revision package.
    expect(await t.client.db.select().from(payAssignments)).toEqual([]);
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

  it('moves a person to a vacant seat on its date and not before', async () => {
    // Sameer (POS-0005, with one report seat) moves to the vacant Quality Engineer seat in 30 days.
    await as(hrAdmin, (s) => issueEmployeeCode(s, t.id('employment:POS-0005')));
    const input: MovementInput = {
      personId: person('POS-0005'),
      kind: 'transfer',
      effectiveOn: inDays(30),
      toPositionId: seat('POS-0013'),
      teamHandling: 'reassign',
      teamToPersonId: person('POS-0004'),
      reason: 'Moving to build the data team',
    };
    await expect(
      as(hrExec, (s) => proposeMovement(s, { ...input, teamHandling: null })),
    ).rejects.toMatchObject({ code: 'errors.movements.teamRequired' });
    const proposed = await approve(input);
    const [row] = await t.client.db.select().from(movements).where(eq(movements.id, proposed.id));
    expect(row!.status).toBe('scheduled');
    expect(await runDueMovements(t.client.db)).toEqual({ applied: 0, failed: 0 });
    const holds = async () =>
      t.client.db
        .select()
        .from(employments)
        .where(eq(employments.personId, person('POS-0005')));
    expect(await holds()).toHaveLength(1);

    const on = new Date(`${inDays(30)}T09:00:00+05:30`);
    expect(await runDueMovements(t.client.db, { now: on })).toEqual({ applied: 1, failed: 0 });
    expect(await runDueMovements(t.client.db, { now: on })).toEqual({ applied: 0, failed: 0 });

    const rows = await holds();
    expect(rows).toHaveLength(2);
    const old = rows.find((r) => r.positionId === seat('POS-0005'))!;
    const next = rows.find((r) => r.positionId === seat('POS-0013'))!;
    expect(old.endDate).toBe(inDays(29));
    expect(next).toMatchObject({ startDate: inDays(30), endDate: null });
    // The team's seat now reports to the named person's seat; its old line stays in history.
    expect((await version(seat('POS-0006'))).reportsToPositionId).toBe(seat('POS-0004'));
    expect(
      (
        await t.client.db
          .select()
          .from(positionVersions)
          .where(eq(positionVersions.positionId, seat('POS-0006')))
      ).length,
    ).toBe(2);
    const chart = await as(hrAdmin, (s) => orgChartAsOf(s, { asOf: inDays(31) }));
    const node = (code: string) => chart.nodes.find((n) => n.id === seat(code))!;
    expect(node('POS-0005')).toMatchObject({ vacant: true, holderName: null });
    expect(node('POS-0013')).toMatchObject({ vacant: false, holderName: 'Sameer Demo-Patil' });
    // The employee code follows the person; the move is not a new join or an exit.
    const details = await t.client.db.select().from(employmentDetails);
    const codeOf = (id: string) => details.find((d) => d.employmentId === id)!;
    expect(codeOf(next.id).employeeCode).toBe(codeOf(old.id).employeeCode);
    expect(codeOf(next.id).continuesEmploymentId).toBe(old.id);
    const timeline = await as(hrAdmin, (s) => careerTimeline(s, person('POS-0005')));
    expect(timeline.filter((e) => e.kind === 'joined')).toHaveLength(1);
    expect(timeline.filter((e) => e.kind === 'exited')).toHaveLength(0);
    expect(timeline.map((e) => e.kind)).toContain('transfer');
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
    await as(lakshmi, (s) =>
      signMovementLetter(
        s,
        { movementId: mine[0]!.id, method: 'typed', typedName: 'Lakshmi Demo-Menon' },
        { store: storage.store },
      ),
    );
    expect((await as(lakshmi, (s) => myMovements(s)))[0]!.letter).toBe('acknowledged');
  });

  it('keeps moves of other departments out of a department-scoped view', async () => {
    const finance: Actor = {
      ...(await t.actor('manager')),
      grants: ['movements.move.read', 'movements.move.propose'].map((permission) => ({
        permission,
        scopeType: 'department' as const,
        scopeRef: t.id('department:FIN'),
        departmentIds: [t.id('department:FIN')],
        roleKey: 'test',
      })),
    };
    expect((await as(finance, (s) => listMovements(s))).rows).toEqual([]);
    await expect(
      as(finance, (s) => movementOptions(s, { personId: person('POS-0007') })),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await as(hrAdmin, (s) => listMovements(s))).rows).toHaveLength(2);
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

  it('refuses a seat move for someone whose pay could not follow it', async () => {
    await seedCompensationForTest(t);
    const [paid] = await t.client.db
      .select({ personId: people.id })
      .from(payAssignments)
      .innerJoin(employments, eq(employments.id, payAssignments.employmentId))
      .innerJoin(people, eq(people.id, employments.personId))
      .where(eq(people.id, person('POS-0009')));
    expect(paid).toBeDefined();
    await expect(
      as(hrExec, (s) =>
        proposeMovement(s, {
          personId: person('POS-0009'),
          kind: 'transfer',
          effectiveOn: inDays(10),
          toPositionId: seat('POS-0010'),
          reason: 'To lead procurement for a while',
        }),
      ),
    ).rejects.toMatchObject({ code: 'errors.movements.payrollCannotFollow' });
    // The same person can still be moved within their seat.
    await as(hrExec, (s) =>
      proposeMovement(s, {
        personId: person('POS-0009'),
        kind: 'redesignation',
        effectiveOn: inDays(10),
        changes: { title: 'Payroll Lead' },
        reason: 'The role has grown',
      }),
    );
  });
});
