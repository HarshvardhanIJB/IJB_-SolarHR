import { and, eq, inArray, ne, sql } from '@solarhr/db/orm';
import { movements, notifications, roleAssignments, roles } from '@solarhr/db';
import {
  withdrawRequest,
  sendBackRequest,
  getRequestDetail,
  approveRequest,
  listInbox,
  NotFoundError,
  rejectRequest,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import { addStaffUser } from '@solarhr/module-people/testing';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APPLY_MAX_ATTEMPTS,
  getMovement,
  myMovements,
  proposeMovement,
  resubmitMovement,
  runDueMovements,
  type MovementInput,
} from './index';
import { seedMovementsForTest } from './testing';

/* One test per finding of the code review of the moves: who may decide, what failure does, what
 * names and flags leave the server. */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('movements: review findings (database)', () => {
  let t: Awaited<ReturnType<typeof createSeededTestDatabase>>;
  let hrAdmin: Actor;
  let hrExec: Actor;

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const person = (code: string) => t.id(`person:${code}`);
  const today = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const inDays = (n: number) =>
    new Date(Date.parse(`${today()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const rename = (code: string, title: string, extra: Partial<MovementInput> = {}) => ({
    personId: person(code),
    kind: 'redesignation' as const,
    effectiveOn: today(),
    changes: { title },
    teamHandling: 'stay' as const,
    reason: 'The role has grown this year',
    ...extra,
  });
  const statusOf = async (id: string) =>
    (await t.client.db.select().from(movements).where(eq(movements.id, id)))[0]!;

  /** Leaves `userId` as the only holder of the roles that could approve. */
  const onlyApprover = async (userId: string) => {
    const approving = await t.client.db
      .select({ id: roles.id })
      .from(roles)
      .where(inArray(roles.key, ['hr_admin', 'admin']));
    await t.client.db.delete(roleAssignments).where(
      and(
        inArray(
          roleAssignments.roleId,
          approving.map((r) => r.id),
        ),
        ne(roleAssignments.userId, userId),
      ),
    );
  };
  const noticesOfNoApprover = async (userId: string) =>
    (
      await t.client.db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, userId),
            eq(notifications.eventKey, 'approvals.request.no_other_approver'),
          ),
        )
    ).length;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedMovementsForTest(t);
    await seedPeopleRequests(t.client.db, t.orgId);
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
  });

  afterAll(async () => {
    await t?.drop();
  });

  it('keeps the person a move is about out of its approval', async () => {
    const subject = await addStaffUser(t, {
      name: 'Subject Demo-Admin',
      role: 'hr_admin',
      scope: 'all',
      personId: person('POS-0007'),
    });
    const proposed = await as(hrExec, (s) => proposeMovement(s, rename('POS-0007', 'Design Lead')));
    const listed = await as(subject, (s) => listInbox(s, { entityType: 'movements.move' }));
    expect(listed.filter((i) => i.requestId === proposed.approvalRequestId)).toEqual([]);

    // The decision is refused too: by the engine, with the module’s own refusal behind it.
    await expect(
      as(subject, (s) => approveRequest(s, proposed.approvalRequestId)),
    ).rejects.toMatchObject({
      code: 'errors.approvals.subjectChecker',
    });
    await expect(
      as(subject, (s) => rejectRequest(s, proposed.approvalRequestId, { comment: 'Not for me' })),
    ).rejects.toMatchObject({
      code: 'errors.approvals.subjectChecker',
    });
    expect((await statusOf(proposed.id)).status).toBe('pending');
    await as(hrAdmin, (s) => approveRequest(s, proposed.approvalRequestId));
    expect((await statusOf(proposed.id)).status).toBe('applied');
  });

  it('marks a move failed on any error, tells both once and does not try again', async () => {
    const proposed = await as(hrExec, (s) =>
      proposeMovement(s, rename('POS-0008', 'Specialist', { effectiveOn: inDays(1) })),
    );
    await as(hrAdmin, (s) => approveRequest(s, proposed.approvalRequestId));
    // Something no rule of ours foresaw: the database refuses a write inside the apply.
    await t.client.db.execute(
      sql.raw(`create function review_break() returns trigger language plpgsql as
        $$ begin raise exception 'broken on purpose'; end $$`),
    );
    await t.client.db.execute(
      sql.raw(`create trigger review_break before insert on movement_letters
        for each row execute function review_break()`),
    );
    const tomorrow = new Date(`${inDays(1)}T10:00:00+05:30`);
    expect(await runDueMovements(t.client.db, { now: tomorrow })).toEqual({
      applied: 0,
      failed: 1,
    });
    expect(await statusOf(proposed.id)).toMatchObject({
      status: 'failed',
      failureCode: 'errors.movements.applyFailed',
    });
    expect(await runDueMovements(t.client.db, { now: tomorrow })).toEqual({
      applied: 0,
      failed: 0,
    });
    const told = await t.client.db
      .select()
      .from(notifications)
      .where(eq(notifications.eventKey, 'movements.move.failed'));
    expect(told.map((n) => n.userId).sort()).toEqual([hrAdmin.userId, hrExec.userId].sort());

    await t.client.db.execute(sql.raw('drop trigger review_break on movement_letters'));
    await as(hrExec, (s) => resubmitMovement(s, proposed.id));
    expect(await statusOf(proposed.id)).toMatchObject({ status: 'pending', failureCode: null });
  });

  it('tries a move again after passing database trouble, a few times, then fails it', async () => {
    const proposed = await as(hrExec, (s) =>
      proposeMovement(s, rename('POS-0004', 'Head of Design', { effectiveOn: inDays(1) })),
    );
    await as(hrAdmin, (s) => approveRequest(s, proposed.approvalRequestId));
    await t.client.db.execute(
      sql.raw(`create function review_deadlock() returns trigger language plpgsql as
        $$ begin raise exception 'deadlock on purpose' using errcode = '40P01'; end $$`),
    );
    await t.client.db.execute(
      sql.raw(`create trigger review_deadlock before insert on movement_letters
        for each row execute function review_deadlock()`),
    );
    const tomorrow = new Date(`${inDays(1)}T10:00:00+05:30`);
    for (let attempt = 1; attempt < APPLY_MAX_ATTEMPTS; attempt += 1) {
      expect(await runDueMovements(t.client.db, { now: tomorrow })).toEqual({
        applied: 0,
        failed: 0,
      });
      expect(await statusOf(proposed.id)).toMatchObject({
        status: 'scheduled',
        applyAttempts: attempt,
      });
    }
    expect(await runDueMovements(t.client.db, { now: tomorrow })).toEqual({
      applied: 0,
      failed: 1,
    });
    expect((await statusOf(proposed.id)).status).toBe('failed');
    await t.client.db.execute(sql.raw('drop trigger review_deadlock on movement_letters'));
  });

  it('answers "not found" alike for any seat or person outside the proposer’s scope', async () => {
    const engineering = t.id('department:ENG');
    const narrow: Actor = {
      ...(await t.actor('manager')),
      grants: ['movements.move.read', 'movements.move.propose', 'org.position.read'].map(
        (permission) => ({
          permission,
          scopeType: 'department' as const,
          scopeRef: engineering,
          departmentIds: [engineering],
          roleKey: 'test',
        }),
      ),
    };
    const [outside] = (
      await t.client.db.execute<{ vacant: string; held: string; holder: string }>(sql`
        select
          (select v.position_id from position_versions v
            where v.org_id = ${t.orgId} and v.department_id <> ${engineering}::uuid
              and v.effective_to is null and v.status = 'active'
              and not exists (select 1 from employments e where e.position_id = v.position_id)
            limit 1) as vacant,
          v.position_id as held, e.person_id as holder
        from position_versions v
        join employments e on e.position_id = v.position_id and e.end_date is null
       where v.org_id = ${t.orgId} and v.department_id <> ${engineering}::uuid
         and v.effective_to is null limit 1`)
    ).rows;
    const attempt = (extra: Partial<MovementInput>) =>
      as(narrow, (s) =>
        proposeMovement(s, {
          personId: person('POS-0005'),
          kind: 'transfer',
          effectiveOn: today(),
          reason: 'Trying a seat elsewhere',
          ...extra,
        }),
      );
    for (const extra of [
      { toPositionId: outside!.held },
      ...(outside!.vacant ? [{ toPositionId: outside!.vacant }] : []),
      { toPositionId: '00000000-0000-4000-8000-00000000dead' },
      { changes: { reportsToPositionId: outside!.held } },
      { teamToPersonId: outside!.holder },
    ])
      await expect(attempt(extra)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('does not tell a person whether their pay is to be revised', async () => {
    const employee = await t.actor('employee');
    const proposed = await as(hrExec, (s) =>
      proposeMovement(s, rename('POS-0005', 'Site Lead', { payRevision: true })),
    );
    await as(hrAdmin, (s) => approveRequest(s, proposed.approvalRequestId));
    expect((await as(employee, (s) => myMovements(s)))[0]!.payRevision).toBeNull();
    expect(await as(employee, (s) => getMovement(s, proposed.id))).toMatchObject({
      payRevision: null,
      payMarker: null,
    });
    expect(await as(hrAdmin, (s) => getMovement(s, proposed.id))).toMatchObject({
      payRevision: true,
      payMarker: 'pending',
    });
  });

  // Last: it takes the approving roles away from everyone but the person the move is about.
  it('says no one else can approve a move only its subject could, and lets it be taken back', async () => {
    const subject = await addStaffUser(t, {
      name: 'Only Demo-Approver',
      role: 'hr_admin',
      scope: 'all',
      personId: person('POS-0011'),
    });
    // The HR executive of the demo covers one company only.
    const maker = await addStaffUser(t, {
      name: 'Maker Demo-Exec',
      role: 'hr_executive',
      scope: 'all',
      personId: null,
    });
    // Others who are not the subject may send it back or reject it: no refusal of ours stops them.
    const first = await as(maker, (s) => proposeMovement(s, rename('POS-0011', 'First Lead')));
    await as(hrAdmin, (s) =>
      sendBackRequest(s, first.approvalRequestId, { comment: 'Another title, please' }),
    );
    await as(maker, (s) => resubmitMovement(s, first.id));
    await as(hrAdmin, (s) =>
      rejectRequest(s, first.approvalRequestId, { comment: 'Not this year' }),
    );
    expect((await statusOf(first.id)).status).toBe('rejected');

    await onlyApprover(subject.userId!);
    const proposed = await as(maker, (s) => proposeMovement(s, rename('POS-0011', 'Only Lead')));
    const detail = await as(maker, (s) => getRequestDetail(s, proposed.approvalRequestId));
    expect(detail.noOtherApprover).toBe(true);
    expect(detail.can.withdraw).toBe(true);
    expect(detail.assignments).toEqual([]);
    expect(await noticesOfNoApprover(maker.userId!)).toBe(1);
    await expect(
      as(subject, (s) => approveRequest(s, proposed.approvalRequestId)),
    ).rejects.toMatchObject({ code: 'errors.approvals.subjectChecker' });
    expect((await statusOf(proposed.id)).status).toBe('pending');
    await as(maker, (s) => withdrawRequest(s, proposed.approvalRequestId));
    expect((await statusOf(proposed.id)).status).toBe('withdrawn');
  });
});
