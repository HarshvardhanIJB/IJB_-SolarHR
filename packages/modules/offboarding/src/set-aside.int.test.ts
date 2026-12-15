import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  auditLog,
  exitCases,
  exitClearanceItems,
  exitEvents,
  people,
} from '@solarhr/db';
import { clearRuleBookCache } from '@solarhr/module-rules';
import {
  approveRequest,
  getRequestDetail,
  listInbox,
  listMyRequests,
  listNotifications,
  reassignApproval,
  loadActor,
  systemActor,
  withdrawRequestAsSystem,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import {
  closeSentBack,
  decideExit,
  exitOfPerson,
  exitWork,
  getExit,
  myExit,
  raiseExit,
  resign,
  resumeExit,
  withdrawExit,
} from './index';
import { addDays } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * A resignation received while a request its person cannot see waits for approval (review of
 * WP-54): the resignation is an ordinary one in every respect the person or their manager can see,
 * the request steps aside and HR is told, a dismissal is not escaped by a quick approval, and two
 * people acting at once get one outcome. Invented people.
 */

const gate = await databaseTestGate();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const farDay = addDays(today, 120);
/** HR's words, wherever a reason is asked for. */
const why = 'Looked at again (invented)';
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
};
/** A payload with what differs between any two resignations (ids and instants) taken out. */
const shape = (value: unknown) =>
  JSON.parse(
    JSON.stringify(value ?? null)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<at>')
      // The audit trail's own running number, shared by every record in the organisation.
      .replace(/"seq":"?\d+"?/g, '"seq":0'),
  ) as unknown;
/** A promise and the function that keeps it. */
const latch = () => {
  let open!: () => void;
  const done = new Promise<void>((resolve) => (open = resolve));
  return { open, done };
};

describe.skipIf(!gate.available)(
  'resigning while a hidden request waits (database)',
  { timeout: 180_000 },
  () => {
    let t: SeededTestDatabase;
    let employee: Actor;
    let manager: Actor;
    let hrAdmin: Actor;
    let hrExec: Actor;
    const person = (code: string) => t.id(`person:${code}`);
    const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
      withScope(t.client.db, actor, work);
    const caseRow = async (id: string) =>
      (await t.client.db.select().from(exitCases).where(eq(exitCases.id, id)))[0]!;
    const requestOf = async (caseId: string) =>
      (
        await t.client.db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, (await caseRow(caseId)).approvalRequestId!))
      )[0]!;
    const link = async (code: string, userKey: string) => {
      await t.client.db
        .update(people)
        .set({ userId: null })
        .where(eq(people.userId, t.userId(userKey)));
      await t.client.db
        .update(people)
        .set({ userId: t.userId(userKey) })
        .where(eq(people.id, person(code)));
    };
    const approverFor = async (requestId: string): Promise<Actor> => {
      const { rows } = await t.client.pool.query<{ id: string }>(
        `select approver_id as id from approval_assignments
          where request_id = $1 and status = 'pending' limit 1`,
        [requestId],
      );
      return loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
    };
    const terminate = async (code: string) =>
      (
        await as(hrExec, (s) =>
          raiseExit(s, {
            personId: person(code),
            reason: 'termination',
            noticeStart: today,
            lastDay: farDay,
            release: 'none',
          }),
        )
      ).id;

    /** The constraint or the guard's words that refuse a direct write; it is rolled back. */
    const refusedBy = async (text: string, values: unknown[]) => {
      const client = await t.client.pool.connect();
      try {
        await client.query('begin');
        await client.query(text, values);
        return 'NOT REFUSED';
      } catch (error) {
        const { constraint, message } = error as { constraint?: string; message: string };
        return constraint ?? message;
      } finally {
        await client.query('rollback');
        client.release();
      }
    };
    /** A second row beside a case, as only a direct insert could make it. */
    const copy = `insert into exit_cases (id, org_id, person_id, employment_id, reason, origin, stage,
        raised_on, notice_start, proposed_last_day, set_aside_on, set_aside_by_case_id,
        legal_entity_id, department_id)
      select $2::uuid, org_id, person_id, employment_id, reason, origin, $3, raised_on, notice_start,
             proposed_last_day, $4::date, $5::uuid, legal_entity_id, department_id
        from exit_cases where id = $1`;

    /** Everything the person and their manager can see and do about the person's resignation. */
    const seen = async (caseId: string) => {
      const requestId = (await caseRow(caseId)).approvalRequestId!;
      const mine = await as(employee, (s) => myExit(s));
      const listed = await as(employee, (s) => listMyRequests(s, { limit: 200 }));
      const inbox = await as(manager, (s) => listInbox(s, {}));
      return shape({
        mine: { canResign: mine.canResign, noticeDays: mine.noticeDays, exit: mine.exit },
        myRequest: listed.filter((r) => r.entityId === caseId),
        myDetail: await as(employee, (s) => getRequestDetail(s, requestId)),
        managerInbox: inbox.filter((r) => r.entityId === caseId),
        managerDetail: await as(manager, (s) => getRequestDetail(s, requestId)),
        managerSummary: await as(manager, (s) => exitOfPerson(s, person('POS-0005'))),
        myInbox: await as(employee, (s) => listInbox(s, {})),
        myWork: await as(employee, (s) => exitWork(s)),
      });
    };
    /** What the person has been told, newest first. */
    const notices = async () =>
      (await as(employee, (s) => listNotifications(s, { limit: 200 }))).map(
        (n) => `${n.eventKey}|${n.title}|${n.body}`,
      );
    /** The notices added while `act` ran. */
    const told = async (act: () => Promise<unknown>) => {
      const before = await notices();
      await act();
      const after = await notices();
      return after.slice(0, after.length - before.length);
    };

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await seedSettlementsForTest(t);
      await seedOffboardingForTest(t);
      await link('POS-0005', 'employee');
      employee = await t.actor('employee');
      manager = await t.actor('manager');
      hrAdmin = await t.actor('hradmin');
      hrExec = await t.actor('hrexec');
    }, 900_000);
    afterAll(async () => {
      await t?.drop();
    });

    let resignation = '';
    let request = '';
    it('is, to the person and the manager, a resignation like any other', async () => {
      let plain: { id: string } | undefined;
      const plainNotices = await told(async () => {
        plain = await as(employee, (s) => resign(s, {}));
      });
      const second = await refusal(as(employee, (s) => resign(s, {})));
      const ordinary = await seen(plain!.id);
      await as(employee, (s) => withdrawExit(s, plain!.id));

      let beside: { id: string } | undefined;
      const besideNotices = await told(async () => {
        request = await terminate('POS-0005');
        beside = await as(employee, (s) => resign(s, {}));
      });
      resignation = beside!.id;
      expect(shape(beside)).toEqual(shape(plain));
      expect(besideNotices).toEqual(plainNotices);
      expect(await refusal(as(employee, (s) => resign(s, {})))).toBe(second);
      expect(await seen(resignation)).toEqual(ordinary);
    });

    it('sets the hidden request aside, closes its approval where the person cannot see, and tells HR', async () => {
      expect(await caseRow(request)).toMatchObject({
        stage: 'set_aside',
        setAsideByCaseId: resignation,
        setAsideOn: today,
      });
      const closed = await requestOf(request);
      expect(closed.status).toBe('withdrawn');
      expect(await refusal(as(employee, (s) => getRequestDetail(s, closed.id)))).toBe(
        'errors.core.notFound',
      );
      // Its maker and the approver it was with still read its trail; the audit says why.
      const { rows } = await t.client.pool.query<{ id: string }>(
        `select approver_id as id from approval_assignments where request_id = $1 limit 1`,
        [closed.id],
      );
      const was = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
      for (const reader of [hrExec, was])
        await expect(as(reader, (s) => getRequestDetail(s, closed.id))).resolves.toBeDefined();
      const [trail] = await t.client.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, request), eq(auditLog.action, 'approval.withdraw')));
      expect(trail!.metadata).toMatchObject({
        reason: 'Set aside: the person resigned.',
        causedByEntityId: resignation,
      });
      // Set aside by the system because of the resignation, never in the person's name.
      const [said] = await t.client.db
        .select()
        .from(exitEvents)
        .where(and(eq(exitEvents.caseId, request), eq(exitEvents.action, 'set_aside')));
      expect(said!.actorId).toBeNull();
      const [written] = await t.client.db
        .select()
        .from(auditLog)
        .where(
          and(eq(auditLog.entityId, request), eq(auditLog.action, 'offboarding.exit.set_aside')),
        );
      expect(written).toMatchObject({
        actorUserId: null,
        metadata: { causedByEntityId: resignation },
      });
      // Only module code on a system session may close a request its maker did not.
      expect(
        await refusal(
          as(hrAdmin, (s) =>
            withdrawRequestAsSystem(s, closed.id, {
              comment: 'Not from a person',
              causedBy: { entityType: 'x', entityId: resignation },
            }),
          ),
        ),
      ).toBe('errors.core.accessDenied');
      expect((await as(hrAdmin, (s) => exitWork(s))).setAside).toBe(1);
      expect(
        await refusal(
          as(hrAdmin, (s) => resumeExit(s, { caseId: request, reason: why, lastDay: farDay })),
        ),
      ).toBe('errors.offboarding.resignationOpen');
    });

    it('holds a set-aside request still in the database', async () => {
      const set = (change: string, ...values: unknown[]) =>
        refusedBy(`update exit_cases set ${change} where id = $1`, [request, ...values]);
      const rewritten = 'a set-aside request cannot be rewritten';
      expect(await set(`note = 'Changed beside'`)).toBe(rewritten);
      expect(await set(`stage = 'pending', note = 'Changed on the way'`)).toBe(rewritten);
      expect(
        await set(
          `stage = 'withdrawn', set_aside_on = null, proposed_last_day = proposed_last_day + 1`,
        ),
      ).toBe(rewritten);
      expect(await set(`stage = 'approved'`)).toBe(
        'an exit case cannot move from set_aside to approved',
      );
      expect(await set('set_aside_on = null')).toBe('exit_cases_set_aside_ck');
      expect(await set(`stage = 'withdrawn'`)).toBe('exit_cases_set_aside_ck');
      // Only a resignation of the same employment can be what it stepped aside for.
      expect(await set('set_aside_by_case_id = $2', request)).toBe(
        'a request steps aside only for a resignation of the same employment',
      );
      const other = '00000000-0000-4000-8000-00000000a51d';
      expect(await refusedBy(copy, [request, other, 'withdrawn', null, other])).toBe(
        'exit_cases_set_aside_by_ck',
      );
      expect(await refusedBy(copy, [request, other, 'set_aside', today, null])).toBe(
        'exit_cases_set_aside_uq',
      );
    });

    it('lets the manager accept as usual and stops the last approval while it is set aside', async () => {
      await as(manager, (s) => decideExit(s, { caseId: resignation, action: 'approve' }));
      const hr = await approverFor((await caseRow(resignation)).approvalRequestId!);
      expect(
        await refusal(as(hr, (s) => decideExit(s, { caseId: resignation, action: 'approve' }))),
      ).toBe('errors.offboarding.setAsideOpen');
      expect((await caseRow(resignation)).stage).toBe('pending');
      const pending = await requestOf(resignation);
      expect(pending.status).toBe('pending');
      const waiting = async () =>
        (
          await t.client.pool.query<{ id: string; approver: string }>(
            `select id, approver_id as approver from approval_assignments
              where request_id = $1 and status = 'pending'`,
            [pending.id],
          )
        ).rows;
      const [mine] = (await waiting()).filter((a) => a.approver === hr.userId);
      expect(mine).toBeDefined();
      // An approver who may not read exits is told only that someone else decides.
      const blind: Actor = {
        ...hr,
        grants: hr.grants.filter((g) => g.permission !== 'offboarding.case.read'),
      };
      expect(await refusal(as(blind, (s) => approveRequest(s, pending.id)))).toBe(
        'errors.offboarding.anotherDecides',
      );
      // Moving the step to someone else does not get round it.
      const admin = await t.actor('admin');
      await as(admin, (s) =>
        reassignApproval(s, {
          requestId: pending.id,
          assignmentId: mine!.id,
          toUserId: admin.userId!,
        }),
      );
      expect(await refusal(as(admin, (s) => approveRequest(s, pending.id)))).toBe(
        'errors.offboarding.setAsideOpen',
      );
      expect((await caseRow(resignation)).stage).toBe('pending');
    });

    it('is taken up again once the resignation is rejected, and not before', async () => {
      const hr = await approverFor((await caseRow(resignation)).approvalRequestId!);
      await as(hr, (s) =>
        decideExit(s, { caseId: resignation, action: 'reject', comment: 'To be looked at first' }),
      );
      expect((await as(hrAdmin, (s) => exitWork(s))).setAsideEnded).toBe(1);
      // A finished resignation is held by nothing, so it says nothing about that.
      expect((await as(hrAdmin, (s) => getExit(s, resignation))).heldBy).toEqual([]);
      // No second request while one is set aside; a second resignation is what it now waits beside.
      expect(await refusal(terminate('POS-0005'))).toBe('errors.offboarding.setAsideWaiting');
      const again_ = (await as(employee, (s) => resign(s, {}))).id;
      expect(await caseRow(request)).toMatchObject({
        stage: 'set_aside',
        setAsideByCaseId: again_,
      });
      expect(await as(hrAdmin, (s) => exitWork(s))).toMatchObject({
        setAside: 1,
        setAsideEnded: 0,
      });
      await as(employee, (s) => withdrawExit(s, again_));
      // Two requests beside one set aside cannot happen by the services; made so, the resignation
      // is refused in words that name no request.
      const extra = '00000000-0000-4000-8000-00000000a520';
      await t.client.pool.query(copy, [request, extra, 'pending', null, null]);
      expect(await refusal(as(employee, (s) => resign(s, {})))).toBe('errors.offboarding.notSent');
      await rewrite(`delete from exit_cases where id = $1`, [extra]);
      // A proposal nobody raised does not stand in the way of taking the request up.
      const proposal = '00000000-0000-4000-8000-00000000a51e';
      await t.client.pool.query(copy, [request, proposal, 'proposed', null, null]);
      await as(hrAdmin, (s) => resumeExit(s, { caseId: request, reason: why, lastDay: farDay }));
      expect((await caseRow(proposal)).stage).toBe('dismissed');
      expect(await caseRow(request)).toMatchObject({
        stage: 'pending',
        setAsideByCaseId: null,
        setAsideOn: null,
      });
      const again = await requestOf(request);
      expect(again).toMatchObject({ status: 'pending', makerId: hrExec.userId });
      expect((await as(hrAdmin, (s) => exitWork(s))).setAsideEnded).toBe(0);
      await as(hrExec, (s) => withdrawExit(s, request));
      // The system closes only an open request, of a type that lets it.
      expect(
        await refusal(
          withScope(t.client.db, systemActor(t.orgId), (s) =>
            withdrawRequestAsSystem(s, again.id, {
              comment: 'Already closed',
              causedBy: { entityType: 'offboarding.case', entityId: resignation },
            }),
          ),
        ),
      ).toBe('errors.approvals.notOpen');
    });

    it('gives one outcome when the approval of the hidden request is under way: the resignation is told', async () => {
      const id = await terminate('POS-0005');
      const approver = await approverFor((await caseRow(id)).approvalRequestId!);
      const decided = latch();
      const held = latch();
      const approving = as(approver, async (s) => {
        await decideExit(s, { caseId: id, action: 'approve' });
        decided.open();
        await held.done;
      });
      await Promise.race([decided.done, approving]);
      let settled = false;
      const resigning = refusal(as(employee, (s) => resign(s, {}))).finally(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
      held.open();
      await approving;
      expect(await resigning).toBe('errors.offboarding.alreadyLeaving');
      expect((await caseRow(id)).stage).toBe('approved');
      // Its clearance items: who signed one changes only with its status.
      const [item] = await t.client.db
        .select()
        .from(exitClearanceItems)
        .where(eq(exitClearanceItems.caseId, id));
      expect(
        await refusedBy('update exit_clearance_items set decided_by = $2 where id = $1', [
          item!.id,
          hrAdmin.userId,
        ]),
      ).toBe('who signed an item changes only with its status');
    });

    it('gives one outcome when the resignation is under way: the approval finds it set aside', async () => {
      await link('POS-0007', 'interviewer');
      const other: Actor = { ...(await t.actor('interviewer')), grants: employee.grants };
      const id = await terminate('POS-0007');
      const requestId = (await caseRow(id)).approvalRequestId!;
      const approver = await approverFor(requestId);
      const resigned = latch();
      const held = latch();
      const resigning = as(other, async (s) => {
        await resign(s, {});
        resigned.open();
        await held.done;
      });
      await Promise.race([resigned.done, resigning]);
      let settled = false;
      // From the inbox: the engine's own path, which locks the request first.
      const approving = refusal(as(approver, (s) => approveRequest(s, requestId))).finally(
        () => (settled = true),
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
      held.open();
      await resigning;
      expect(await approving).toBe('errors.approvals.notPending');
      expect((await caseRow(id)).stage).toBe('set_aside');
    });

    /** Writes with the guards off, for a state the services never make. */
    const rewrite = async (text: string, values: unknown[]) => {
      const client = await t.client.pool.connect();
      try {
        await client.query('begin');
        await client.query(`set local session_replication_role = replica`);
        await client.query(text, values);
        await client.query('commit');
      } finally {
        client.release();
      }
      clearRuleBookCache(t.orgId);
    };
    const give = (userKey: string, roleKey: string) =>
      t.client.pool.query(
        `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
         select $1, $2, r.id, 'all', '2024-04-01' from roles r where r.org_id = $1 and r.key = $3`,
        [t.orgId, t.userId(userKey), roleKey],
      );
    /** The next approver of a case's request decides it on the exit's screen. */
    const decide = async (id: string, action: 'approve' | 'reject' | 'send_back') => {
      const approver = await approverFor((await caseRow(id)).approvalRequestId!);
      await as(approver, (s) =>
        decideExit(s, {
          caseId: id,
          action,
          comment: action === 'approve' ? null : 'Look again (invented)',
        }),
      );
    };

    it('sets aside a sent-back request of the other kinds, which HR withdraws with a reason', async () => {
      // A second HR approver, there before the resignation is submitted.
      await give('director', 'hr_admin');
      // The stories below raise for people outside the HR executive's own reach.
      await give('hrexec', 'hr_admin');
      hrExec = await t.actor('hrexec');
      await link('POS-0011', 'employee');
      const id = (
        await as(hrExec, (s) =>
          raiseExit(s, {
            personId: person('POS-0011'),
            reason: 'end_of_contract',
            noticeStart: today,
            lastDay: farDay,
            release: 'none',
          }),
        )
      ).id;
      await decide(id, 'send_back');
      resignation = (await as(employee, (s) => resign(s, {}))).id;
      expect((await caseRow(id)).stage).toBe('set_aside');
      expect((await requestOf(id)).status).toBe('withdrawn');
      // The person can neither take it up nor end it.
      for (const act of [
        () => as(employee, (s) => resumeExit(s, { caseId: id, reason: why, lastDay: farDay })),
        () => as(employee, (s) => withdrawExit(s, id, why)),
      ])
        expect(await refusal(act())).toBe('errors.core.accessDenied');
      expect(await refusal(as(hrAdmin, (s) => withdrawExit(s, id)))).toBe(
        'errors.offboarding.reasonRequired',
      );
      await as(hrAdmin, (s) => withdrawExit(s, id, why));
      expect(await caseRow(id)).toMatchObject({ stage: 'withdrawn', setAsideOn: null });
      const [said] = await t.client.db
        .select()
        .from(exitEvents)
        .where(and(eq(exitEvents.caseId, id), eq(exitEvents.action, 'withdrawn')));
      expect(said).toMatchObject({ comment: why, actorId: hrAdmin.userId });
      const [written] = await t.client.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, id), eq(auditLog.action, 'offboarding.exit.withdrawn')));
      expect(written!.metadata).toMatchObject({ reason: why });
    });

    it('takes the resignation’s last approval from someone other than who withdrew the request', async () => {
      await decide(resignation, 'approve');
      const approve = (s: ScopedSession) =>
        decideExit(s, { caseId: resignation, action: 'approve' });
      expect(await refusal(as(hrAdmin, approve))).toBe('errors.offboarding.withdrewSetAside');
      expect((await requestOf(resignation)).status).toBe('pending');
      // Whoever else is asked at this step may.
      const { rows } = await t.client.pool.query<{ approver: string }>(
        `select approver_id as approver from approval_assignments
          where request_id = $1 and status = 'pending' and approver_id <> $2 limit 1`,
        [(await requestOf(resignation)).id, hrAdmin.userId],
      );
      const other = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.approver });
      await as(other, approve);
      expect((await caseRow(resignation)).stage).toBe('approved');
    });

    it('asks a second person of that resignation only, not of a later one', async () => {
      await link('POS-0008', 'employee');
      const id = await terminate('POS-0008');
      const first = (await as(employee, (s) => resign(s, {}))).id;
      await as(hrAdmin, (s) => withdrawExit(s, id, why));
      await as(employee, (s) => withdrawExit(s, first));
      const later = (await as(employee, (s) => resign(s, {}))).id;
      // The manager's step by whoever is asked for it, then HR's by who withdrew the request.
      const { rows } = await t.client.pool.query<{ approver: string }>(
        `select approver_id as approver from approval_assignments
          where request_id = $1 and status = 'pending' and approver_id <> $2 limit 1`,
        [(await requestOf(later)).id, hrAdmin.userId],
      );
      const stepOne = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.approver });
      const approve = (s: ScopedSession) => decideExit(s, { caseId: later, action: 'approve' });
      await as(stepOne, approve);
      await as(hrAdmin, approve);
      expect((await caseRow(later)).stage).toBe('approved');
    });

    let stranded = '';
    it('lets HR close a resignation left sent back, with a reason its person reads', async () => {
      await link('POS-0012', 'employee');
      stranded = await terminate('POS-0012');
      const id = (await as(employee, (s) => resign(s, {}))).id;
      const close = (reason: string) => (s: ScopedSession) =>
        closeSentBack(s, { caseId: id, reason });
      expect(await refusal(as(hrAdmin, close(why)))).toBe('errors.offboarding.notCloseable');
      await decide(id, 'send_back');
      expect(
        await refusal(
          as(hrAdmin, (s) => resumeExit(s, { caseId: stranded, reason: why, lastDay: farDay })),
        ),
      ).toBe('errors.offboarding.resignationOpen');
      expect(await refusal(as(employee, close(why)))).toBe('errors.core.accessDenied');
      expect(await refusal(as(hrAdmin, close(' ')))).toBe('errors.offboarding.reasonRequired');
      const requestId = (await caseRow(id)).approvalRequestId!;
      const news = await told(() => as(hrAdmin, close(why)));
      expect((await caseRow(id)).stage).toBe('withdrawn');
      expect(news).toEqual([`offboarding.exit.closed|HR closed your resignation|Reason: ${why}`]);
      // The person sees one entry for it, HR's: in the request's trail and on their own page.
      const detail = await as(employee, (s) => getRequestDetail(s, requestId));
      const closing = detail.trail.filter((e) => e.action === 'withdraw');
      expect(closing).toMatchObject([{ actorId: null, comment: why }]);
      expect(closing[0]!.metadata).toMatchObject({ closedBy: 'hr' });
      const events = await t.client.db.select().from(exitEvents).where(eq(exitEvents.caseId, id));
      expect(events.map((e) => e.action)).toContain('closed_by_hr');
      expect(events.map((e) => e.action)).not.toContain('withdrawn');
      const { history } = await as(employee, (s) => myExit(s));
      expect(history.find((h) => h.id === id)).toMatchObject({ closedReason: why });
      const [written] = await t.client.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, id), eq(auditLog.action, 'offboarding.exit.closed')));
      expect(written).toMatchObject({ actorUserId: hrAdmin.userId, metadata: { reason: why } });
      expect((await as(hrAdmin, (s) => exitWork(s))).setAsideEnded).toBe(1);
    });

    it('checks a request taken up again as it would a new one', async () => {
      const resume =
        (change: Partial<{ reason: string; lastDay: string; release: 'waiver' | 'in_lieu' }>) =>
        (s: ScopedSession) =>
          resumeExit(s, {
            caseId: stranded,
            reason: why,
            lastDay: farDay,
            releaseReason: change.release ? 'Said at the desk (invented)' : null,
            ...change,
          });
      const tried = (change: Parameters<typeof resume>[0]) => refusal(as(hrAdmin, resume(change)));
      const soon = addDays(today, 5);
      expect(await tried({ reason: 'no' })).toBe('errors.offboarding.reasonRequired');
      expect(await tried({ lastDay: addDays(today, -1) })).toBe(
        'errors.offboarding.lastDayBeforeNotice',
      );
      expect(await tried({ lastDay: soon })).toBe('errors.offboarding.releaseNeeded');

      // The policy no longer pays notice in lieu.
      const policy = (paid: boolean) =>
        rewrite(
          `update rule_versions set "values" = jsonb_set("values", '{pay_notice_shortfall,value}', $2)
            where org_id = $1 and pack_key = 'settlement_policy'`,
          [t.orgId, String(paid)],
        );
      await policy(false);
      try {
        expect(await tried({ lastDay: soon, release: 'in_lieu' })).toBe(
          'errors.offboarding.inLieuNotPaid',
        );
      } finally {
        await policy(true);
      }

      // The grade has no notice period to look up.
      const { rows: versions } = await t.client.pool.query<{ id: string; status: string }>(
        `select id, status from rule_versions where org_id = $1 and pack_key = 'grade_policy'`,
        [t.orgId],
      );
      await rewrite(
        `update rule_versions set status = 'draft'
          where org_id = $1 and pack_key = 'grade_policy'`,
        [t.orgId],
      );
      try {
        expect(await tried({})).toBe('errors.offboarding.noNotice');
      } finally {
        for (const v of versions)
          await rewrite(`update rule_versions set status = $2 where id = $1`, [v.id, v.status]);
      }

      // Payroll has closed the month of that last day.
      const row = await caseRow(stranded);
      const { rows: group } = await t.client.pool.query<{ id: string; le: string }>(
        `select id, legal_entity_id as le from payroll_pay_groups where org_id = $1 limit 1`,
        [t.orgId],
      );
      const { rows: run } = await t.client.pool.query<{ id: string }>(
        `insert into payroll_runs (org_id, pay_group_id, legal_entity_id, period_from, period_to, pay_date, status)
         values ($1, $2, $3, $4, $5, $5, 'approved') returning id`,
        [t.orgId, group[0]!.id, group[0]!.le, `${today.slice(0, 8)}01`, addDays(today, 40)],
      );
      await t.client.pool.query(
        `insert into payroll_run_people (org_id, run_id, person_id, employment_id, legal_entity_id)
         values ($1, $2, $3, $4, $5)`,
        [t.orgId, run[0]!.id, row.personId, row.employmentId, group[0]!.le],
      );
      await t.client.pool.query(`update payroll_runs set status = 'locked' where id = $1`, [
        run[0]!.id,
      ]);
      expect(await tried({ lastDay: soon, release: 'waiver' })).toBe(
        'errors.offboarding.lastDayPaid',
      );

      // The case is about an employment that is no longer the person's.
      const elsewhere = await t.client.pool.query<{ id: string }>(
        `select id from employments where person_id = $1 and end_date is null limit 1`,
        [person('POS-0003')],
      );
      await rewrite(`update exit_cases set employment_id = $2 where id = $1`, [
        stranded,
        elsewhere.rows[0]!.id,
      ]);
      expect(await tried({})).toBe('errors.offboarding.employmentChanged');
      await rewrite(`update exit_cases set employment_id = $2 where id = $1`, [
        stranded,
        row.employmentId,
      ]);

      // With all of that out of the way it waits for approval again, with the day confirmed.
      await as(hrAdmin, resume({}));
      expect(await caseRow(stranded)).toMatchObject({
        stage: 'pending',
        proposedLastDay: farDay,
        setAsideOn: null,
      });
      const again = await requestOf(stranded);
      const { rows: asked } = await t.client.pool.query<{ approver: string }>(
        `select approver_id as approver from approval_assignments
          where request_id = $1 and status = 'pending'`,
        [again.id],
      );
      const approvers = asked.map((a) => a.approver);
      expect(approvers.length).toBeGreaterThan(0);
      // Neither its raiser nor whoever took it up is asked.
      expect(approvers).not.toContain(hrExec.userId);
      expect(approvers).not.toContain(hrAdmin.userId);
      const [said] = await t.client.db
        .select()
        .from(exitEvents)
        .where(and(eq(exitEvents.caseId, stranded), eq(exitEvents.action, 'resumed')));
      expect(said).toMatchObject({ comment: why, actorId: hrAdmin.userId });
      const [written] = await t.client.db
        .select()
        .from(auditLog)
        .where(
          and(eq(auditLog.entityId, stranded), eq(auditLog.action, 'offboarding.exit.resumed')),
        );
      expect(written!.metadata).toMatchObject({ reason: why });
      await as(hrExec, (s) => withdrawExit(s, stranded));
    });

    /** A second account with the employee's rights, sitting on the person of that code. */
    const employeeAt = async (code: string): Promise<Actor> => {
      await link(code, 'interviewer');
      return { ...(await t.actor('interviewer')), grants: employee.grants };
    };
    /** Holds `first` open while `second` runs into it; gives back what `second` came to. */
    const overtaken = async <A, B>(
      first: { actor: Actor; work: (s: ScopedSession) => Promise<A> },
      second: () => Promise<B>,
    ): Promise<{ first: A; second: B }> => {
      const done = latch();
      const held = latch();
      let value!: A;
      const running = as(first.actor, async (s) => {
        value = await first.work(s);
        done.open();
        await held.done;
      });
      // If the first one fails there is no signal: its error ends the test.
      await Promise.race([done.done, running]);
      let settled = false;
      const following = second().finally(() => (settled = true));
      following.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
      held.open();
      await running;
      return { first: value, second: await following };
    };
    const raiseFor = (code: string, proposalId?: string) => (s: ScopedSession) =>
      raiseExit(s, {
        personId: person(code),
        reason: 'end_of_contract',
        noticeStart: today,
        lastDay: farDay,
        release: 'none',
        ...(proposalId ? { proposalId } : {}),
      });

    it('tells nobody "a case is open" when HR’s request lands while they resign', async () => {
      const other = await employeeAt('POS-0003');
      const { first, second } = await overtaken({ actor: hrExec, work: raiseFor('POS-0003') }, () =>
        as(other, (s) => resign(s, {})),
      );
      expect(await caseRow(first.id)).toMatchObject({
        stage: 'set_aside',
        setAsideByCaseId: second.id,
      });
    });

    it('refuses HR, not the person, when the resignation is the one that lands first', async () => {
      const other = await employeeAt('POS-0007');
      await rewrite(
        `update exit_cases set stage = 'withdrawn', set_aside_on = null
          where person_id = $1 and stage not in ('withdrawn', 'rejected', 'dismissed')`,
        [person('POS-0007')],
      );
      const { second } = await overtaken({ actor: other, work: (s) => resign(s, {}) }, () =>
        refusal(as(hrExec, raiseFor('POS-0007'))),
      );
      expect(second).toBe('errors.offboarding.caseOpen');
    });

    it('sets aside a request taken up again while the person resigns once more', async () => {
      const other = await employeeAt('POS-0004');
      const id = await terminate('POS-0004');
      const before = (await as(other, (s) => resign(s, {}))).id;
      await decide(before, 'reject');
      const { second } = await overtaken(
        {
          actor: hrAdmin,
          work: (s) => resumeExit(s, { caseId: id, reason: why, lastDay: farDay }),
        },
        () => as(other, (s) => resign(s, {})),
      );
      expect(await caseRow(id)).toMatchObject({
        stage: 'set_aside',
        setAsideByCaseId: second.id,
      });
    });

    it('sets aside a proposal HR raised while the person resigned', async () => {
      const other = await employeeAt('POS-0001');
      const proposal = '00000000-0000-4000-8000-00000000a51f';
      await t.client.pool.query(
        `insert into exit_cases (id, org_id, person_id, employment_id, reason, origin, stage,
           raised_on, notice_start, proposed_last_day, legal_entity_id, department_id)
         select $1, e.org_id, e.person_id, e.id, 'end_of_contract', 'proposed', 'proposed', $3, $3,
                $4, v.legal_entity_id, v.department_id
           from employments e
           join position_versions v on v.position_id = e.position_id and v.effective_to is null
          where e.person_id = $2 and e.end_date is null`,
        [proposal, person('POS-0001'), today, farDay],
      );
      const { second } = await overtaken(
        { actor: hrExec, work: raiseFor('POS-0001', proposal) },
        () => as(other, (s) => resign(s, {})),
      );
      expect(await caseRow(proposal)).toMatchObject({
        stage: 'set_aside',
        setAsideByCaseId: second.id,
      });
    });

    // Last: it moves the HR admin's own account onto the person concerned.
    it('gives the person concerned none of HR’s handles, whatever rights they hold', async () => {
      await link('POS-0009', 'hradmin');
      const id = await terminate('POS-0009');
      const own = (await as(hrAdmin, (s) => resign(s, {}))).id;
      expect(await caseRow(id)).toMatchObject({ stage: 'set_aside', setAsideByCaseId: own });
      expect(await refusal(as(hrAdmin, (s) => getExit(s, id)))).toBe('errors.core.notFound');
      const director = await t.actor('director');
      const mineAndTheirs = [
        (await as(hrAdmin, (s) => exitWork(s))).setAside,
        (await as(director, (s) => exitWork(s))).setAside,
      ];
      expect(mineAndTheirs[1]! - mineAndTheirs[0]!).toBe(1);
      for (const act of [
        () => as(hrAdmin, (s) => resumeExit(s, { caseId: id, reason: why, lastDay: farDay })),
        () => as(hrAdmin, (s) => withdrawExit(s, id, why)),
      ])
        expect(await refusal(act())).toBe('errors.offboarding.ownExit');
    });
  },
);
