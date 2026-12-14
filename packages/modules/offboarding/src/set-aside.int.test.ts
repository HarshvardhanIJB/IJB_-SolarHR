import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { approvalRequests, auditLog, exitCases, people } from '@solarhr/db';
import {
  approveRequest,
  getRequestDetail,
  listInbox,
  listMyRequests,
  loadActor,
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
  decideExit,
  exitOfPerson,
  exitWork,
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
      });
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
      const plain = await as(employee, (s) => resign(s, {}));
      const ordinary = await seen(plain.id);
      await as(employee, (s) => withdrawExit(s, plain.id));

      request = await terminate('POS-0005');
      resignation = (await as(employee, (s) => resign(s, {}))).id;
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
      expect(await refusal(as(hrAdmin, (s) => resumeExit(s, request)))).toBe(
        'errors.offboarding.resignationOpen',
      );
    });

    it('lets the manager accept as usual and stops the last approval while it is set aside', async () => {
      await as(manager, (s) => decideExit(s, { caseId: resignation, action: 'approve' }));
      const hr = await approverFor((await caseRow(resignation)).approvalRequestId!);
      expect(
        await refusal(as(hr, (s) => decideExit(s, { caseId: resignation, action: 'approve' }))),
      ).toBe('errors.offboarding.setAsideOpen');
      expect((await caseRow(resignation)).stage).toBe('pending');
    });

    it('is taken up again once the resignation is rejected, and not before', async () => {
      const hr = await approverFor((await caseRow(resignation)).approvalRequestId!);
      await as(hr, (s) =>
        decideExit(s, { caseId: resignation, action: 'reject', comment: 'To be looked at first' }),
      );
      expect((await as(hrAdmin, (s) => exitWork(s))).setAsideEnded).toBe(1);
      await as(hrAdmin, (s) => resumeExit(s, request));
      expect(await caseRow(request)).toMatchObject({
        stage: 'pending',
        setAsideByCaseId: null,
        setAsideOn: null,
      });
      const again = await requestOf(request);
      expect(again).toMatchObject({ status: 'pending', makerId: hrExec.userId });
      expect((await as(hrAdmin, (s) => exitWork(s))).setAsideEnded).toBe(0);
      await as(hrExec, (s) => withdrawExit(s, request));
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
      await decided.done;
      let settled = false;
      const resigning = refusal(as(employee, (s) => resign(s, {}))).finally(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
      held.open();
      await approving;
      expect(await resigning).toBe('errors.offboarding.alreadyLeaving');
      expect((await caseRow(id)).stage).toBe('approved');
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
      await resigned.done;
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
  },
);
