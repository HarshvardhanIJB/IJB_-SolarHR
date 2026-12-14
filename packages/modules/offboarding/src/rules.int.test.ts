import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, isNull } from '@solarhr/db/orm';
import {
  auditLog,
  employments,
  exitCases,
  people,
  roleAssignments,
  settlements,
} from '@solarhr/db';
import {
  approveRequest,
  getRequestDetail,
  loadActor,
  searchRequests,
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
import { createPerson, startEmployment } from '@solarhr/module-org';
import { seedAssetsForTest } from '@solarhr/module-assets/testing';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import {
  decideExit,
  exitOfPerson,
  getExit,
  listExits,
  myExit,
  overrideClearance,
  raiseExit,
  requestChange,
  resign,
  runOffboardingDaily,
} from './index';
import { addDays } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * The rules around the story: an exit HR raises is approved by someone else holding the approving
 * permission, never by whoever raised it or the person it is about, and the person sees nothing of
 * it before approval; a withdrawal or a new last working day after approval needs approval again
 * and is refused, with words, when the seat was filled, the position closed, payroll locked a month
 * it touches, the settlement moved on or the last day passed; retirements are proposed, never
 * approved by themselves; a death offers no relieving letter. Invented people throughout.
 */

const gate = await databaseTestGate();
const istToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
};

describe.skipIf(!gate.available)('exit rules (database)', { timeout: 180_000 }, () => {
  let t: SeededTestDatabase;
  let employee: Actor;
  let manager: Actor;
  let hrAdmin: Actor;
  let hrExec: Actor;
  let admin: Actor;
  let lakshmi: Actor;
  let rohan: Actor;
  const today = istToday();
  const person = (code: string) => t.id(`person:${code}`);
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  /** Whoever the engine asked (the test database holds more than one HR administrator). */
  const approverFor = async (requestId: string): Promise<Actor> => {
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select a.approver_id as id from approval_assignments a join users u on u.id = a.approver_id
        where a.request_id = $1 and a.status = 'pending' order by u.email limit 1`,
      [requestId],
    );
    return loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
  };
  const approverOfCase = async (id: string) => approverFor((await caseOf(id)).approvalRequestId!);
  const caseOf = async (id: string) =>
    (await t.client.db.select().from(exitCases).where(eq(exitCases.id, id)))[0]!;
  const endOf = async (employmentId: string) =>
    (await t.client.db.select().from(employments).where(eq(employments.id, employmentId)))[0]!
      .endDate;
  const link = (code: string, user: string) =>
    t.client.db
      .update(people)
      .set({ userId: t.userId(user) })
      .where(eq(people.id, person(code)));
  /** The same user, also holding the permission to approve exits. */
  const mayApprove = (actor: Actor): Actor => ({
    ...actor,
    grants: [
      ...actor.grants,
      {
        permission: 'offboarding.case.approve',
        scopeType: 'all',
        scopeRef: null,
        departmentIds: [],
        roleKey: 'test',
      },
    ],
  });
  /** Approves a pending case with the last day the case asks for (release named when needed). */
  const approveAs = async (actor: Actor, caseId: string, lastDay: string) => {
    const view = await as(actor, (s) => getExit(s, caseId));
    const early = lastDay < view.notice.ends && view.notice.requiredDays > 0;
    await as(actor, (s) =>
      decideExit(s, {
        caseId,
        action: 'approve',
        lastDay,
        release: early ? 'waiver' : 'none',
        releaseReason: early ? 'The company releases them early' : null,
      }),
    );
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    await seedAssetsForTest(t);
    await seedOffboardingForTest(t);
    await link('POS-0005', 'employee');
    await link('POS-0007', 'interviewer');
    await link('POS-0003', 'hrexec');
    await link('POS-0002', 'hradmin');
    await link('POS-0004', 'manager');
    employee = await t.actor('employee');
    manager = await t.actor('manager');
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
    admin = await t.actor('admin');
    lakshmi = await t.actor('interviewer');
    rohan = await t.actor('hrexec');
  }, 900_000);

  afterEach(() => vi.useRealTimers());
  afterAll(async () => {
    vi.useRealTimers();
    await t?.drop();
  });

  let termination = '';
  it('a termination is invisible to its person before approval and cannot be approved by its raiser or its person', async () => {
    const { id } = await as(hrExec, (s) =>
      raiseExit(s, {
        personId: person('POS-0007'),
        reason: 'termination',
        noticeStart: today,
        lastDay: addDays(today, 30),
        release: 'waiver',
        releaseReason: 'Notice waived by the company',
        note: 'Repeated breach of the site safety rules (invented).',
      }),
    );
    termination = id;
    const row = await caseOf(id);
    expect((await as(lakshmi, (s) => myExit(s))).exit).toBeNull();
    expect(await refusal(as(lakshmi, (s) => getExit(s, id)))).toBe('errors.core.notFound');
    expect(await refusal(as(lakshmi, (s) => listExits(s)))).toBe('errors.core.accessDenied');
    expect(await as(manager, (s) => exitOfPerson(s, person('POS-0007')))).toBeNull();
    // The raiser and the person are refused as such, though both hold the approving permission.
    expect(
      await refusal(as(mayApprove(hrExec), (s) => approveRequest(s, row.approvalRequestId!))),
    ).toBe('errors.approvals.makerChecker');
    expect(
      await refusal(as(mayApprove(lakshmi), (s) => approveRequest(s, row.approvalRequestId!))),
    ).toBe('errors.core.notFound');
    expect((await caseOf(id)).stage).toBe('pending');
    await approveAs(hrAdmin, id, addDays(today, 30));
    expect((await caseOf(id)).stage).toBe('approved');
    // Now the person sees it; the manager sees "leaving on" and nothing of the kind or grounds.
    // Only that it ends, and when: no kind, no notice figures.
    expect((await as(lakshmi, (s) => myExit(s))).exit).toMatchObject({
      reason: null,
      noticeStart: null,
      stage: 'approved',
      lastDay: addDays(today, 30),
    });
    expect(await as(lakshmi, (s) => exitOfPerson(s, person('POS-0007')))).toMatchObject({
      visibility: 'date_only',
      reason: null,
    });
    expect(await as(manager, (s) => exitOfPerson(s, person('POS-0007')))).toEqual({
      visibility: 'date_only',
      caseId: null,
      reason: null,
      stage: 'approved',
      lastDay: addDays(today, 30),
    });
    const full = await as(hrAdmin, (s) => exitOfPerson(s, person('POS-0007')));
    expect(full).toMatchObject({ visibility: 'full', reason: 'termination', caseId: id });
  });

  it('an exit raised by HR admin goes to someone else who may approve (the fallback administrators)', async () => {
    const { id } = await as(hrAdmin, (s) =>
      raiseExit(s, {
        personId: person('POS-0008'),
        reason: 'retrenchment',
        noticeStart: today,
        lastDay: addDays(today, 40),
        release: 'waiver',
        releaseReason: 'Notice paid in lieu by the company',
      }),
    );
    const row = await caseOf(id);
    expect(await refusal(as(hrAdmin, (s) => approveRequest(s, row.approvalRequestId!)))).toBe(
      'errors.approvals.makerChecker',
    );
    const other = await approverOfCase(id);
    expect(other.userId).not.toBe(hrAdmin.userId);
    await approveAs(other, id, addDays(today, 40));
    expect(await caseOf(id)).toMatchObject({ stage: 'approved', approvedBy: other.userId });
  });

  it('a termination of an HR person stays out of every read of theirs unless it is approved', async () => {
    // Rohan holds HR rights (case reading, approvals reading): none of them shows his own termination.
    await t.client.db.insert(roleAssignments).values({
      orgId: t.orgId,
      userId: t.userId('hrexec'),
      roleId: t.id('role:hr_admin'),
      scopeType: 'all',
      effectiveFrom: '2020-01-01',
    });
    const reader = await t.actor('hrexec');
    const { id } = await as(hrAdmin, (s) =>
      raiseExit(s, {
        personId: person('POS-0003'),
        reason: 'dismissal',
        noticeStart: today,
        lastDay: addDays(today, 30),
        release: 'waiver',
        releaseReason: 'Dismissed without notice (invented)',
      }),
    );
    const row = await caseOf(id);
    expect(await refusal(as(reader, (s) => getRequestDetail(s, row.approvalRequestId!)))).toBe(
      'errors.core.notFound',
    );
    const found = await as(reader, (s) => searchRequests(s, { limit: 500 }));
    expect(found.map((r) => r.id)).not.toContain(row.approvalRequestId);
    expect((await as(reader, (s) => listExits(s))).rows.map((r) => r.id)).not.toContain(id);
    expect(await refusal(as(reader, (s) => getExit(s, id)))).toBe('errors.core.notFound');
    expect((await as(reader, (s) => myExit(s))).exit).toBeNull();
    // Another HR reader sees it; rejected, it stays hidden from the person it was about.
    expect((await as(admin, (s) => getRequestDetail(s, row.approvalRequestId!))).request.id).toBe(
      row.approvalRequestId,
    );
    const decider = await approverOfCase(id);
    await as(decider, (s) =>
      decideExit(s, { caseId: id, action: 'reject', comment: 'Not proven' }),
    );
    expect(await refusal(as(reader, (s) => getRequestDetail(s, row.approvalRequestId!)))).toBe(
      'errors.core.notFound',
    );
    const after = await as(reader, (s) => searchRequests(s, { limit: 500 }));
    expect(after.map((r) => r.id)).not.toContain(row.approvalRequestId);
    expect((await as(reader, (s) => myExit(s))).exit).toBeNull();
    expect((await as(admin, (s) => getRequestDetail(s, row.approvalRequestId!))).request.id).toBe(
      row.approvalRequestId,
    );
  });

  it('refuses an approver without the approving permission even when the route reaches them', async () => {
    // A holder of the HR role whose role lost `offboarding.case.approve` is refused by the handler.
    const { id } = await as(hrExec, (s) =>
      raiseExit(s, {
        personId: person('POS-0001'),
        reason: 'end_of_contract',
        noticeStart: today,
        lastDay: addDays(today, 200),
      }),
    );
    const row = await caseOf(id);
    const asked = await approverOfCase(id);
    const stripped: Actor = {
      ...asked,
      grants: asked.grants.filter(
        (g) => !['offboarding.case.approve', 'offboarding.*', '*'].includes(g.permission),
      ),
    };
    expect(await refusal(as(stripped, (s) => approveRequest(s, row.approvalRequestId!)))).toBe(
      'errors.offboarding.notApprover',
    );
    await approveAs(await approverOfCase(id), id, addDays(today, 200));
  });

  it('withdraws a resignation after approval with a second approval: the employment and the seat come back', async () => {
    const { id } = await as(employee, (s) => resign(s, {}));
    await as(manager, (s) => decideExit(s, { caseId: id, action: 'approve' }));
    await approveAs(hrAdmin, id, addDays(today, 20));
    const approved = await caseOf(id);
    expect(await endOf(approved.employmentId)).toBe(addDays(today, 20));
    const change = await as(employee, (s) =>
      requestChange(s, { caseId: id, kind: 'withdraw', reason: 'Decided to stay.' }),
    );
    // Asked once only.
    expect(
      await refusal(
        as(employee, (s) => requestChange(s, { caseId: id, kind: 'withdraw', reason: 'Again.' })),
      ),
    ).toBe('errors.offboarding.changePending');
    const [request] = (
      await t.client.pool.query<{ id: string }>(
        `select approval_request_id as id from exit_case_changes where id = $1`,
        [change.id],
      )
    ).rows;
    // The employee cannot approve their own change.
    expect(await refusal(as(employee, (s) => approveRequest(s, request!.id)))).toBe(
      'errors.approvals.makerChecker',
    );
    await as(hrAdmin, (s) => approveRequest(s, request!.id));
    const after = await caseOf(id);
    expect(after).toMatchObject({ stage: 'withdrawn', employmentEnded: false, settlementId: null });
    expect(await endOf(after.employmentId)).toBeNull();
    const [cancelled] = await t.client.db
      .select()
      .from(settlements)
      .where(eq(settlements.employmentId, after.employmentId));
    expect(cancelled!.status).toBe('cancelled');
    expect((await as(employee, (s) => myExit(s))).canResign).toBe(true);
  });

  let rohanCase = '';
  it('moves the last working day later, then earlier: the end moves and a new settlement opens each time', async () => {
    const { id } = await as(rohan, (s) => resign(s, {}));
    rohanCase = id;
    // Kavita is Rohan's manager and accepts; HR's step then goes past her (an earlier approver).
    await as(hrAdmin, (s) => decideExit(s, { caseId: id, action: 'approve' }));
    await approveAs(await approverOfCase(id), id, addDays(today, 15));
    const first = await caseOf(id);
    const later = addDays(today, 25);
    const view = await as(rohan, (s) => myExit(s));
    const early = later < view.exit!.noticeEnds;
    const change = await as(rohan, (s) =>
      requestChange(s, {
        caseId: id,
        kind: 'change_date',
        newLastDay: later,
        release: early ? 'early_release' : 'none',
        releaseReason: early ? 'Finishing the audit first' : null,
        reason: 'Finishing the audit first.',
      }),
    );
    const requestId = (
      await t.client.pool.query<{ id: string }>(
        `select approval_request_id as id from exit_case_changes where id = $1`,
        [change.id],
      )
    ).rows[0]!.id;
    const changeApprover = await approverFor(requestId);
    await as(changeApprover, (s) => approveRequest(s, requestId));
    const second = await caseOf(id);
    expect(second.approvedLastDay).toBe(later);
    expect(await endOf(second.employmentId)).toBe(later);
    expect(second.settlementId).not.toBe(first.settlementId);
    const [old] = await t.client.db
      .select()
      .from(settlements)
      .where(eq(settlements.id, first.settlementId!));
    expect(old!.status).toBe('cancelled');
    const [fresh] = await t.client.db
      .select()
      .from(settlements)
      .where(eq(settlements.id, second.settlementId!));
    expect(fresh).toMatchObject({ lastWorkingDay: later, status: 'draft' });
  });

  it('refuses a withdrawal when the seat was filled after the last working day, saying so', async () => {
    const row = await caseOf(rohanCase);
    const job = (
      await t.client.db.select().from(employments).where(eq(employments.id, row.employmentId))
    )[0]!;
    await withScope(t.client.db, systemActor(t.orgId), async (s) => {
      const next = await createPerson(s, { fullName: 'Invented Replacement Hire' });
      await startEmployment(s, {
        personId: next.id,
        positionId: job.positionId,
        startDate: addDays(row.approvedLastDay!, 1),
      });
    });
    expect(
      await refusal(
        as(rohan, (s) =>
          requestChange(s, { caseId: rohanCase, kind: 'withdraw', reason: 'Staying after all.' }),
        ),
      ),
    ).toBe('errors.offboarding.seatTaken');
    // An earlier day is still possible: the seat stays free before the new holder starts.
    const short = addDays(today, 18) < (await as(rohan, (s) => myExit(s))).exit!.noticeEnds;
    const change = await as(rohan, (s) =>
      requestChange(s, {
        caseId: rohanCase,
        kind: 'change_date',
        newLastDay: addDays(today, 18),
        release: short ? 'early_release' : 'none',
        releaseReason: short ? 'Leaving a week sooner' : null,
        reason: 'Leaving a week sooner.',
      }),
    );
    expect(change.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('refuses a change when the position is closed, when payroll locked the month, when the settlement moved on, and after the last day', async () => {
    const row = await caseOf(termination);
    const job = (
      await t.client.db.select().from(employments).where(eq(employments.id, row.employmentId))
    )[0]!;
    // Closed position.
    await t.client.pool.query(
      `update position_versions set status = 'closed' where position_id = $1 and effective_to is null`,
      [job.positionId],
    );
    expect(
      await refusal(
        as(hrExec, (s) =>
          requestChange(s, { caseId: termination, kind: 'withdraw', reason: 'Reviewed again.' }),
        ),
      ),
    ).toBe('errors.offboarding.positionClosed');
    await t.client.pool.query(
      `update position_versions set status = 'active' where position_id = $1 and effective_to is null`,
      [job.positionId],
    );
    // Payroll locked a month the change touches.
    const group = (
      await t.client.pool.query<{ id: string; le: string }>(
        `select id, legal_entity_id as le from payroll_pay_groups where org_id = $1 limit 1`,
        [t.orgId],
      )
    ).rows[0]!;
    const month = row.approvedLastDay!.slice(0, 8);
    const run = (
      await t.client.pool.query<{ id: string }>(
        `insert into payroll_runs (org_id, pay_group_id, legal_entity_id, period_from, period_to, pay_date, status)
         values ($1, $2, $3, $4, $5, $5, 'approved') returning id`,
        [t.orgId, group.id, group.le, `${month}01`, row.approvedLastDay],
      )
    ).rows[0]!;
    await t.client.pool.query(
      `insert into payroll_run_people (org_id, run_id, person_id, employment_id, legal_entity_id)
       values ($1, $2, $3, $4, $5)`,
      [t.orgId, run.id, row.personId, row.employmentId, group.le],
    );
    await t.client.pool.query(`update payroll_runs set status = 'locked' where id = $1`, [run.id]);
    expect(
      await refusal(
        as(hrExec, (s) =>
          requestChange(s, { caseId: termination, kind: 'withdraw', reason: 'Reviewed again.' }),
        ),
      ),
    ).toBe('errors.offboarding.payrollLocked');
    // The settlement moved beyond its draft (on another case).
    const other = await caseOf(rohanCase);
    await t.client.pool.query(
      `update settlements set status = 'verifying', prepared_by = $2 where id = $1`,
      [other.settlementId, t.userId('payroll')],
    );
    expect(
      await refusal(
        as(rohan, (s) =>
          requestChange(s, {
            caseId: rohanCase,
            kind: 'change_date',
            newLastDay: addDays(today, 16),
            reason: 'Again.',
          }),
        ),
      ),
    ).toBe('errors.offboarding.settlementMoved');
    expect((await as(hrAdmin, (s) => getExit(s, rohanCase))).changeBlock).toBe('settlementMoved');
    // After the last working day nothing changes any more.
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(`${addDays(row.approvedLastDay!, 2)}T12:00:00+05:30`));
    expect(
      await refusal(
        as(hrExec, (s) =>
          requestChange(s, { caseId: termination, kind: 'withdraw', reason: 'Too late.' }),
        ),
      ),
    ).toBe('errors.offboarding.lastDayPassed');
  });

  it('lets a holder of the override permission settle without full clearance, with a reason, audited', async () => {
    expect(
      await refusal(
        as(hrExec, (s) => overrideClearance(s, { caseId: termination, reason: 'Paying now.' })),
      ),
    ).toBe('errors.core.accessDenied');
    await as(hrAdmin, (s) =>
      overrideClearance(s, {
        caseId: termination,
        reason: 'Statutory deadline: pay before clearance.',
      }),
    );
    const view = await as(hrAdmin, (s) => getExit(s, termination));
    expect(view.clearance!.override).toMatchObject({
      reason: 'Statutory deadline: pay before clearance.',
    });
    expect(view.settlement!.waitingOnClearance).toBe(false);
    const audit = await t.client.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, termination),
          eq(auditLog.action, 'offboarding.clearance.overridden'),
        ),
      );
    expect(audit).toHaveLength(1);
  });

  it('proposes a retirement ahead of the date, once, and never approves it by itself', async () => {
    // Tarun (POS-0011) reaches the pack's retirement age (58) in 20 days.
    const birthday = addDays(today, 20);
    // 58 years before a 29 February is never a leap year: born on the 28th then.
    const dob = `${Number(birthday.slice(0, 4)) - 58}${birthday.slice(4)}`.replace(
      /-02-29$/,
      '-02-28',
    );
    await t.client.pool.query(
      `insert into person_details (org_id, person_id, date_of_birth) values ($1, $2, $3)
       on conflict (person_id) do update set date_of_birth = excluded.date_of_birth`,
      [t.orgId, person('POS-0011'), dob],
    );
    const now = new Date();
    expect((await runOffboardingDaily(t.client.db, { now })).proposed).toBeGreaterThanOrEqual(1);
    await runOffboardingDaily(t.client.db, { now });
    const proposed = await t.client.db
      .select()
      .from(exitCases)
      .where(and(eq(exitCases.personId, person('POS-0011')), eq(exitCases.reason, 'retirement')));
    expect(proposed).toHaveLength(1);
    expect(proposed[0]).toMatchObject({
      stage: 'proposed',
      origin: 'proposed',
      approvedLastDay: null,
    });
    const [job] = await t.client.db
      .select()
      .from(employments)
      .where(and(eq(employments.id, proposed[0]!.employmentId), isNull(employments.endDate)));
    expect(job).toBeDefined();
    // HR raises it, with its date, and it goes for approval like any other.
    await as(hrAdmin, (s) =>
      raiseExit(s, {
        personId: person('POS-0011'),
        reason: 'retirement',
        noticeStart: today,
        lastDay: proposed[0]!.proposedLastDay,
        release: 'waiver',
        releaseReason: 'Retirement on the fixed date',
        proposalId: proposed[0]!.id,
      }).catch(() =>
        raiseExit(s, {
          personId: person('POS-0011'),
          reason: 'retirement',
          noticeStart: today,
          lastDay: proposed[0]!.proposedLastDay,
          proposalId: proposed[0]!.id,
        }),
      ),
    );
    expect((await caseOf(proposed[0]!.id)).stage).toBe('pending');
  });

  it('a death carries no notice and offers no relieving letter', async () => {
    const { id } = await as(hrAdmin, (s) =>
      raiseExit(s, {
        personId: person('POS-0009'),
        reason: 'death',
        noticeStart: today,
        lastDay: today,
      }),
    );
    const decider = await approverOfCase(id);
    await as(decider, (s) => decideExit(s, { caseId: id, action: 'approve' }));
    const view = await as(hrAdmin, (s) => getExit(s, id));
    expect(view.notice).toMatchObject({ requiredDays: 0, shortfallDays: 0 });
    expect(view.letters!.offered).toEqual(['experience']);
    expect(view.letters!.blocks.relieving).toBe('noRelievingOnDeath');
    const [settlement] = await t.client.db
      .select()
      .from(settlements)
      .where(eq(settlements.id, (await caseOf(id)).settlementId!));
    expect(settlement).toMatchObject({
      reason: 'death',
      noticeRequiredDays: 0,
      noticeServedDays: 0,
    });
  });
});
