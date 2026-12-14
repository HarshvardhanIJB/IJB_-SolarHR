import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, sql } from '@solarhr/db/orm';
import {
  approvalActions,
  approvalAssignments,
  approvalRequests,
  approvalRequestSteps,
  auditLog,
  notifications,
  people,
  roleAssignments,
  rolePermissions,
  roles,
  type Database,
} from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { AccessDeniedError, DomainError, NotFoundError } from '../errors';
import { createDelegation } from './delegations';
import {
  approveRequest,
  reassignApproval,
  rejectRequest,
  resubmitRequest,
  sendBackRequest,
  submitForApproval,
  withdrawRequest,
  type ActionOptions,
} from './engine';
import { runSlaSweep } from './escalation';
import type { ApprovalFacts } from './facts';
import { getRequestDetail, inboxCounts, listInbox, searchRequests } from './queries';
import { defineApprovalEntity, type ApprovalEntityDef, type ApprovalSubjectKind } from './registry';
import { insertWorkflowVersion, type WorkflowInput } from './workflows';
import { runner } from './test-fixture';

/** After the seeded versions (2024-04-01), so these one-step workflows are the ones in force. */
const WORKFLOW_START = new Date('2025-01-01T00:00:00Z');

/*
 * The subject rule: the person a request is about is never assigned to it, never sees it as theirs
 * to decide, and is refused at decision (approve, reject, send back) whatever their role,
 * delegation or escalation position; a delegate never acts for them. When only the subject could
 * take a step, it goes to the fallback role, then to the administrators; with nobody left it waits
 * and the maker is told. The same holds whichever separate-user rule (maker, submitter, earlier
 * approver, subject) emptied the step, so a self-request (maker = subject) routes like any other.
 *
 * Seed: hradmin and (here) hrexec hold hr_admin org-wide; payroll, director and admin hold their
 * roles alone. Each seeded user except admin has a person record linked to their login.
 */

const gate = await databaseTestGate();

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

function codeOf(error: unknown): string | undefined {
  return error instanceof DomainError ? error.code : undefined;
}

/**
 * Every approval entity of the product whose requests are about a person (the evidence table in
 * docs/handoffs/approval-subject-rule.md), with the role that decides it in the seeded workflows.
 * Each gets a one-step workflow here; the engine rule is the same for all of them.
 */
const SUBJECT_ENTITIES: { entityType: string; subject: Exclude<ApprovalSubjectKind, 'none'> }[] = [
  { entityType: 'leave.request', subject: 'person' },
  { entityType: 'leave.cancellation', subject: 'person' },
  { entityType: 'leave.adjustment', subject: 'person' },
  { entityType: 'attendance.regularisation', subject: 'person' },
  { entityType: 'attendance.holiday_work', subject: 'person' },
  { entityType: 'period_close.overtime', subject: 'person' },
  { entityType: 'period_close.adjustment', subject: 'person' },
  { entityType: 'payroll.adjustment', subject: 'person' },
  { entityType: 'payroll.hold', subject: 'person' },
  { entityType: 'expenses.claim', subject: 'person' },
  { entityType: 'expenses.emergency_claim', subject: 'person' },
  { entityType: 'joining.conversion', subject: 'person' },
  { entityType: 'joining.probation_decision', subject: 'person' },
  { entityType: 'people.identifier_change', subject: 'person' },
  { entityType: 'people.bank_change', subject: 'person' },
  { entityType: 'compensation.pay_assignment', subject: 'person' },
  { entityType: 'compensation.contribution_setting', subject: 'person' },
  { entityType: 'compensation.allowance_exception', subject: 'person' },
  { entityType: 'org.position_change', subject: 'optional' },
];

const ONE_STEP = (entityType: string, role: string, fallbackRoleKey: string): WorkflowInput => ({
  entityType,
  name: `Subject rule: ${entityType}`,
  effectiveFrom: WORKFLOW_START,
  fallbackRoleKey,
  steps: [{ name: 'Decide', approver: { kind: 'role', ref: role } }],
});

describe.skipIf(!gate.available)('approval subject rule (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let r: ReturnType<typeof runner>;
  const uid = (key: string) => t.userId(key);
  const person = new Map<string, string>();

  /** Registers a stub entity and its workflow (role step, fallback role). */
  async function entity(
    entityType: string,
    role: string,
    fallback: string,
    subject: 'person' | 'optional' = 'person',
    extra: Partial<WorkflowInput> = {},
    hooks: Pick<ApprovalEntityDef, 'readPermission' | 'currentSubjects'> = {},
  ) {
    defineApprovalEntity({ entityType, subject, ...hooks });
    await insertWorkflowVersion(db, t.orgId, { ...ONE_STEP(entityType, role, fallback), ...extra });
  }

  /** Submits as `makerKey` a request about `subjectId` (a person id or a user id). */
  const submit = (
    makerKey: string,
    entityType: string,
    subjectId: string | null,
    options: ActionOptions & { facts?: ApprovalFacts } = {},
  ) =>
    r.as(makerKey, (s) =>
      submitForApproval(
        s,
        {
          entityType,
          entityId: randomUUID(),
          makerId: s.actor.userId!,
          title: 'Request about a person',
          facts: {
            legalEntityId: t.id('entity:DHE'),
            ...(subjectId ? { subjectId } : {}),
            ...options.facts,
          },
        },
        options,
      ),
    );

  const pendingApprovers = async (requestId: string) =>
    (
      await db
        .select({ approverId: approvalAssignments.approverId })
        .from(approvalAssignments)
        .where(
          and(
            eq(approvalAssignments.requestId, requestId),
            eq(approvalAssignments.status, 'pending'),
          ),
        )
    )
      .map((row) => row.approverId)
      .sort();

  const assignedEver = async (requestId: string) =>
    (
      await db
        .select({ approverId: approvalAssignments.approverId })
        .from(approvalAssignments)
        .where(eq(approvalAssignments.requestId, requestId))
    ).map((row) => row.approverId);

  const trailOf = (requestId: string) =>
    db
      .select({
        action: approvalActions.action,
        actorId: approvalActions.actorId,
        metadata: approvalActions.metadata,
      })
      .from(approvalActions)
      .where(eq(approvalActions.requestId, requestId))
      .orderBy(asc(approvalActions.seq));

  const inboxIds = async (key: string) =>
    (await r.as(key, (s) => listInbox(s, { limit: 500 }))).map((item) => item.requestId);

  const eventsFor = async (requestId: string, eventKey: string) =>
    (
      await db
        .select({ userId: notifications.userId })
        .from(notifications)
        .where(
          and(
            eq(notifications.eventKey, eventKey),
            sql`${notifications.link}->>'entityId' = ${requestId}`,
          ),
        )
    ).map((row) => row.userId);

  /** Every way of deciding, as `key`: each must be refused with `code`. */
  async function refusedAll(key: string, requestId: string, code: string, onBehalfOf?: string) {
    const input = onBehalfOf ? { onBehalfOf } : {};
    const attempts = [
      () => r.as(key, (s) => approveRequest(s, requestId, input)),
      () => r.as(key, (s) => rejectRequest(s, requestId, { ...input, comment: 'No' })),
      () => r.as(key, (s) => sendBackRequest(s, requestId, { ...input, comment: 'Fix it' })),
    ];
    for (const attempt of attempts) {
      const error = await errorOf(attempt());
      expect(error).toBeInstanceOf(AccessDeniedError);
      expect(codeOf(error)).toBe(code);
    }
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    r = runner(t);
    // A second org-wide HR administrator, so there is "another holder of the role".
    await db.insert(roleAssignments).values({
      orgId: t.orgId,
      userId: uid('hrexec'),
      roleId: t.id('role:hr_admin'),
      scopeType: 'all',
      effectiveFrom: '2020-01-01',
    });
    for (const key of ['hradmin', 'hrexec', 'payroll', 'director', 'employee', 'manager']) {
      const [row] = await db
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.orgId, t.orgId), eq(people.userId, uid(key))));
      person.set(key, row!.id);
    }
    for (const { entityType, subject } of SUBJECT_ENTITIES) {
      await entity(entityType, 'hr_admin', 'hr_admin', subject);
    }
  });
  afterAll(() => t?.drop());

  describe('every entity type about a person', () => {
    it.each(SUBJECT_ENTITIES)(
      '$entityType: the subject holding the role is not assigned, has nothing in the inbox, is refused; another holder approves',
      async ({ entityType }) => {
        // The payroll officer asks about the HR administrator; hr_admin decides.
        const request = await submit('payroll', entityType, person.get('hradmin')!);
        expect(await pendingApprovers(request.id)).toEqual([uid('hrexec')]);
        expect(await assignedEver(request.id)).not.toContain(uid('hradmin'));

        expect(await inboxIds('hradmin')).not.toContain(request.id);
        const counts = await r.as('hradmin', (s) => inboxCounts(s));
        expect(counts.byEntityType.find((row) => row.entityType === entityType)).toBeUndefined();
        const detail = await r.as('hradmin', (s) => getRequestDetail(s, request.id));
        expect(detail.can.decide).toBe(false);

        await refusedAll('hradmin', request.id, 'errors.approvals.subjectChecker');

        expect(await inboxIds('hrexec')).toContain(request.id);
        const done = await r.as('hrexec', (s) => approveRequest(s, request.id));
        expect(done.status).toBe('approved');
        // Routing did not change (another holder was there): no route-change entry.
        expect((await trailOf(request.id)).map((row) => row.action)).toEqual(['submit', 'approve']);
      },
    );
  });

  describe('how the subject is named', () => {
    it('applies the same when the subject is given as a user id', async () => {
      const request = await submit('payroll', 'leave.request', uid('hradmin'));
      expect(await pendingApprovers(request.id)).toEqual([uid('hrexec')]);
      expect(await inboxIds('hradmin')).not.toContain(request.id);
      await refusedAll('hradmin', request.id, 'errors.approvals.subjectChecker');
    });

    it('refuses an entity about a person that names nobody, and leaves an optional one alone', async () => {
      const error = await errorOf(submit('payroll', 'leave.request', null));
      expect(codeOf(error)).toBe('errors.approvals.subjectRequired');
      // A new position (no holder) names nobody: both HR administrators are asked.
      const request = await submit('payroll', 'org.position_change', null);
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin'), uid('hrexec')].sort());
    });
  });

  describe('delegation', () => {
    it('never lets an approver hand the request to its subject', async () => {
      // hrexec delegates to hradmin, who is the subject: hradmin may not act for hrexec.
      await r.as('hrexec', (s) =>
        createDelegation(s, {
          delegateId: uid('hradmin'),
          startsOn: '2020-01-01',
          endsOn: '2099-12-31',
          entityTypes: ['people.bank_change'],
        }),
      );
      const request = await submit('payroll', 'people.bank_change', person.get('hradmin')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('hrexec')]);
      expect(await inboxIds('hradmin')).not.toContain(request.id);
      await refusedAll('hradmin', request.id, 'errors.approvals.subjectChecker', uid('hrexec'));
      await refusedAll('hradmin', request.id, 'errors.approvals.subjectChecker');
      // The approver of record still decides.
      expect((await r.as('hrexec', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it("never lets a delegate act for the subject's own (stale) assignment", async () => {
      // hradmin (the subject) delegates to the director; an assignment to hradmin exists from
      // before the rule. The director may not decide it for hradmin.
      await r.as('hradmin', (s) =>
        createDelegation(s, {
          delegateId: uid('director'),
          startsOn: '2020-01-01',
          endsOn: '2099-12-31',
          entityTypes: ['people.identifier_change'],
        }),
      );
      const request = await submit('payroll', 'people.identifier_change', person.get('hradmin')!);
      // Simulate the old engine: the request went to its subject only.
      await db
        .update(approvalAssignments)
        .set({ approverId: uid('hradmin') })
        .where(eq(approvalAssignments.requestId, request.id));
      expect(await inboxIds('director')).not.toContain(request.id);
      await refusedAll('director', request.id, 'errors.approvals.subjectChecker', uid('hradmin'));
      await refusedAll('director', request.id, 'errors.approvals.subjectChecker');
    });
  });

  describe('nobody left to approve', () => {
    beforeAll(async () => {
      await entity('test.subject_fallback', 'payroll', 'hr_admin');
      await entity('test.subject_admin', 'director', 'director');
      await entity('test.subject_nobody', 'admin', 'admin');
      await entity('test.subject_self', 'payroll', 'payroll');
    });

    it('goes to the fallback role when the subject is the only holder of the step role', async () => {
      const request = await submit('employee', 'test.subject_fallback', person.get('payroll')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin'), uid('hrexec')].sort());
      const entry = (await trailOf(request.id)).find((row) => row.action === 'reassign');
      expect(entry).toEqual({
        action: 'reassign',
        actorId: null,
        metadata: {
          reason: 'subjectExcluded',
          route: 'fallback',
          toUserIds: [uid('hradmin'), uid('hrexec')].sort(),
        },
      });
      // The payroll officer reads no approvals: the request does not exist for them.
      expect(await errorOf(r.as('payroll', (s) => approveRequest(s, request.id)))).toBeInstanceOf(
        NotFoundError,
      );
      expect(await inboxIds('payroll')).not.toContain(request.id);
      expect((await r.as('hradmin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('goes to the administrators when the subject holds the step and the fallback role alone', async () => {
      const request = await submit('employee', 'test.subject_admin', person.get('director')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('admin')]);
      const entry = (await trailOf(request.id)).find((row) => row.action === 'reassign');
      expect(entry?.metadata).toEqual({
        reason: 'subjectExcluded',
        route: 'admin',
        toUserIds: [uid('admin')],
      });
      await refusedAll('director', request.id, 'errors.approvals.subjectChecker');
      expect((await r.as('admin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('waits, says why and tells the maker when the subject is the only administrator', async () => {
      // A one-admin organisation: the request is about the administrator (who has no person
      // record, so the subject is given as their user id).
      const request = await submit('employee', 'test.subject_nobody', uid('admin'));
      expect(request.status).toBe('pending');
      expect(await pendingApprovers(request.id)).toEqual([]);
      const last = (await trailOf(request.id)).at(-1);
      expect(last?.action).toBe('step_unassigned');
      expect(last?.metadata).toEqual({ fallbackRoleKey: 'admin', reason: 'noOtherApprover' });
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([
        uid('employee'),
      ]);

      const seen = await r.as('employee', (s) => getRequestDetail(s, request.id));
      expect(seen.noOtherApprover).toBe(true);
      expect(seen.can.withdraw).toBe(true);
      // Never approved by default, never by the subject, never handed to the subject.
      await refusedAll('admin', request.id, 'errors.approvals.subjectChecker');
      const reassign = await errorOf(
        r.as('admin', (s) =>
          reassignApproval(s, { requestId: request.id, toUserId: uid('payroll') }),
        ),
      );
      expect(codeOf(reassign)).toBe('errors.approvals.subjectChecker');
      const toSubject = await errorOf(
        r.as('hradmin', (s) =>
          reassignApproval(s, { requestId: request.id, toUserId: uid('admin') }),
        ),
      );
      expect(codeOf(toSubject)).toBe('errors.approvals.subjectChecker');
      // Another administrator of approvals can still add someone; then the state clears.
      await r.as('hradmin', (s) =>
        reassignApproval(s, { requestId: request.id, toUserId: uid('director') }),
      );
      expect((await r.as('employee', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        false,
      );
      expect((await r.as('employee', (s) => withdrawRequest(s, request.id))).status).toBe(
        'withdrawn',
      );
    });

    it('routes a self-request as the subject case: to the administrators when the maker holds the role alone', async () => {
      // The payroll officer asks about themself; the only payroll holder is the maker.
      const request = await submit('payroll', 'test.subject_self', person.get('payroll')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('admin')]);
      const trail = await trailOf(request.id);
      expect(trail.map((row) => row.action)).toEqual(['submit', 'reassign']);
      expect(trail[1]).toEqual({
        action: 'reassign',
        actorId: null,
        metadata: { reason: 'subjectExcluded', route: 'admin', toUserIds: [uid('admin')] },
      });
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([]);
      const detail = await r.as('payroll', (s) => getRequestDetail(s, request.id));
      expect(detail.noOtherApprover).toBe(false);
      const error = await errorOf(r.as('payroll', (s) => approveRequest(s, request.id)));
      expect(codeOf(error)).toBe('errors.approvals.makerChecker');
      expect((await r.as('admin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('keeps a self-request with another holder unchanged', async () => {
      const request = await submit('hradmin', 'leave.request', person.get('hradmin')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('hrexec')]);
      expect((await trailOf(request.id)).map((row) => row.action)).toEqual(['submit']);
      const error = await errorOf(r.as('hradmin', (s) => approveRequest(s, request.id)));
      expect(codeOf(error)).toBe('errors.approvals.makerChecker');
    });
  });

  describe('requests made before the rule', () => {
    it('refuses the subject at decision and the sweep re-routes the request', async () => {
      const request = await submit('payroll', 'payroll.hold', person.get('hradmin')!);
      // Simulate the old engine: assigned to its subject (and only to them).
      await db
        .update(approvalAssignments)
        .set({ approverId: uid('hradmin') })
        .where(eq(approvalAssignments.requestId, request.id));
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin')]);
      expect(await inboxIds('hradmin')).not.toContain(request.id);
      await refusedAll('hradmin', request.id, 'errors.approvals.subjectChecker');

      const swept = await runSlaSweep(db, { now: new Date() });
      expect(swept.rerouted).toBeGreaterThanOrEqual(1);
      expect(await pendingApprovers(request.id)).toEqual([uid('hrexec')]);
      const reroutes = (await trailOf(request.id)).filter((row) => row.action === 'reassign');
      expect(reroutes[0]).toEqual({
        action: 'reassign',
        actorId: null,
        metadata: { reason: 'subjectExcluded', fromUserIds: [uid('hradmin')] },
      });
      const [stale] = await db
        .select({ status: approvalAssignments.status })
        .from(approvalAssignments)
        .where(
          and(
            eq(approvalAssignments.requestId, request.id),
            eq(approvalAssignments.approverId, uid('hradmin')),
          ),
        );
      expect(stale?.status).toBe('reassigned');
      // A second sweep finds nothing more to do for it.
      await runSlaSweep(db, { now: new Date() });
      expect((await trailOf(request.id)).filter((row) => row.action === 'reassign')).toHaveLength(
        1,
      );
      expect((await r.as('hrexec', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('drops only the stale assignment when someone else is still assigned', async () => {
      const request = await submit('payroll', 'payroll.adjustment', person.get('hradmin')!);
      // As the old engine would have: the subject assigned next to another approver.
      await db.execute(sql`
        insert into approval_assignments (org_id, request_id, request_step_id, approver_id, source)
        select org_id, request_id, request_step_id, ${uid('hradmin')}::uuid, source
          from approval_assignments where request_id = ${request.id}::uuid`);
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin'), uid('hrexec')].sort());
      await runSlaSweep(db, { now: new Date() });
      expect(await pendingApprovers(request.id)).toEqual([uid('hrexec')]);
      const [row] = await db
        .select({ status: approvalRequests.status })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, request.id));
      expect(row?.status).toBe('pending');
    });
  });

  describe('escalation', () => {
    it('never escalates to the subject', async () => {
      await entity('test.subject_escalate', 'payroll', 'hr_admin', 'person', {
        steps: [
          {
            name: 'Decide',
            approver: { kind: 'role', ref: 'payroll' },
            slaHours: 1,
            escalateAfterHours: 1,
            escalateTo: { kind: 'role', ref: 'hr_admin' },
          },
        ],
      });
      const t0 = new Date('2026-06-01T04:00:00Z');
      const request = await submit('employee', 'test.subject_escalate', person.get('hradmin')!, {
        now: t0,
      });
      expect(await pendingApprovers(request.id)).toEqual([uid('payroll')]);
      const HOUR = 3_600_000;
      await runSlaSweep(db, { now: new Date(t0.getTime() + 2 * HOUR) });
      await runSlaSweep(db, { now: new Date(t0.getTime() + 4 * HOUR) });
      expect(await pendingApprovers(request.id)).toEqual([uid('hrexec'), uid('payroll')].sort());
      const escalate = (await trailOf(request.id)).find((row) => row.action === 'escalate');
      expect(escalate?.metadata).toEqual({
        escalatedTo: [uid('hrexec')],
        reason: 'subjectExcluded',
        route: 'rule',
      });
    });
  });

  describe('review fixes', () => {
    const HOUR = 3_600_000;
    const ALL_OF = (entityType: string): Partial<WorkflowInput> => ({
      steps: [{ name: 'Both', approver: { kind: 'role', ref: 'hr_admin' }, mode: 'all' }],
      fallbackRoleKey: 'hr_admin',
      entityType,
    });

    /** Adds a pending assignment to the request's active step, as the old engine could have. */
    const staleRow = (requestId: string, userId: string) =>
      db.execute(sql`
        insert into approval_assignments (org_id, request_id, request_step_id, approver_id, source)
        select org_id, request_id, request_step_id, ${userId}::uuid, 'rule'
          from approval_assignments where request_id = ${requestId}::uuid limit 1`);

    const stepStatus = async (requestId: string) =>
      (
        await db
          .select({ status: approvalRequestSteps.status })
          .from(approvalRequestSteps)
          .where(eq(approvalRequestSteps.requestId, requestId))
      ).map((row) => row.status);

    const statusOf = async (requestId: string) =>
      (
        await db
          .select({ status: approvalRequests.status })
          .from(approvalRequests)
          .where(eq(approvalRequests.id, requestId))
      )[0]?.status;

    beforeAll(async () => {
      await entity(
        'test.subject_all_decide',
        'hr_admin',
        'hr_admin',
        'person',
        ALL_OF('test.subject_all_decide'),
      );
      await entity(
        'test.subject_all_sweep',
        'hr_admin',
        'hr_admin',
        'person',
        ALL_OF('test.subject_all_sweep'),
      );
      await entity(
        'test.subject_all_old',
        'hr_admin',
        'hr_admin',
        'person',
        ALL_OF('test.subject_all_old'),
      );
      await entity(
        'test.subject_sealed',
        'director',
        'director',
        'person',
        {},
        {
          readPermission: 'test.sealed.read',
        },
      );
      await entity('test.subject_others', 'payroll', 'payroll');
      await entity('test.subject_remind', 'admin', 'admin', 'person', {
        steps: [
          {
            name: 'Decide',
            approver: { kind: 'role', ref: 'admin' },
            slaHours: 1,
            escalateAfterHours: 1,
          },
        ],
      });
      await entity('test.subject_escalate_only', 'payroll', 'hr_admin', 'person', {
        steps: [
          {
            name: 'Decide',
            approver: { kind: 'role', ref: 'payroll' },
            slaHours: 1,
            escalateAfterHours: 1,
            escalateTo: { kind: 'role', ref: 'director' },
          },
        ],
      });
    });

    // 1. An "all of" step with a stale row held by its subject.
    it('all of, decision first: the other approver completes the step; the stale row is superseded', async () => {
      const request = await submit('employee', 'test.subject_all_decide', person.get('hrexec')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin')]);
      await staleRow(request.id, uid('hrexec'));
      const done = await r.as('hradmin', (s) => approveRequest(s, request.id));
      expect(done.status).toBe('approved');
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect(await stepStatus(request.id)).toEqual(['approved']);
    });

    it('all of, sweep first: the stale row goes, the step is not re-assigned, the other approver completes it', async () => {
      const request = await submit('employee', 'test.subject_all_sweep', person.get('hrexec')!);
      await staleRow(request.id, uid('hrexec'));
      await runSlaSweep(db, { now: new Date() });
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin')]);
      expect(await assignedEver(request.id)).toHaveLength(2);
      expect((await r.as('hradmin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('all of, approved under the old engine: the sweep completes the step instead of re-assigning it', async () => {
      const request = await submit('employee', 'test.subject_all_old', person.get('hrexec')!);
      await staleRow(request.id, uid('hrexec'));
      // hradmin approved before the change; only the subject's row is left pending.
      await db
        .update(approvalAssignments)
        .set({ status: 'approved', actedBy: uid('hradmin'), actedAt: new Date() })
        .where(
          and(
            eq(approvalAssignments.requestId, request.id),
            eq(approvalAssignments.approverId, uid('hradmin')),
          ),
        );
      await runSlaSweep(db, { now: new Date() });
      expect(await statusOf(request.id)).toBe('approved');
      expect(await stepStatus(request.id)).toEqual(['approved']);
      expect(await assignedEver(request.id)).toHaveLength(2);
    });

    // 2. The administrator route.
    it('goes to the administrators when the maker rule alone empties the step', async () => {
      // The payroll officer is the maker and the only payroll holder; the subject is not a candidate.
      const request = await submit('payroll', 'test.subject_others', person.get('director')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('admin')]);
      expect((await trailOf(request.id)).at(-1)).toEqual({
        action: 'reassign',
        actorId: null,
        metadata: { reason: 'separateUser', route: 'admin', toUserIds: [uid('admin')] },
      });
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([]);
      await refusedAll('director', request.id, 'errors.approvals.subjectChecker');
      expect((await r.as('admin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('assigns only administrators who may read the kind of request (sealed entity)', async () => {
      // Only the director holds the step and fallback role, and is the subject; the administrator
      // lacks the entity's read permission, so nobody is assigned and the maker is told.
      const request = await submit('employee', 'test.subject_sealed', person.get('director')!);
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect((await trailOf(request.id)).at(-1)?.metadata).toEqual({
        fallbackRoleKey: 'director',
        reason: 'noOtherApprover',
      });
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([
        uid('employee'),
      ]);
      expect((await r.as('employee', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        true,
      );
    });

    // 3. The state survives reminders and escalations; nobody is reminded.
    it('keeps "no one else can approve" after the SLA passes, and reminds nobody', async () => {
      const t0 = new Date('2026-07-01T04:00:00Z');
      const request = await submit('employee', 'test.subject_remind', uid('admin'), { now: t0 });
      expect((await r.as('employee', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        true,
      );
      await runSlaSweep(db, { now: new Date(t0.getTime() + 2 * HOUR) });
      await runSlaSweep(db, { now: new Date(t0.getTime() + 4 * HOUR) });
      const actions = (await trailOf(request.id)).map((row) => row.action);
      expect(actions).not.toContain('remind');
      expect(actions).toContain('escalate');
      expect(await eventsFor(request.id, 'approvals.request.reminder')).toEqual([]);
      expect((await r.as('employee', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        true,
      );
    });

    // Notes.
    it('records each refused attempt by the subject in an audit row that survives the rollback', async () => {
      const request = await submit('payroll', 'leave.request', person.get('hradmin')!);
      await refusedAll('hradmin', request.id, 'errors.approvals.subjectChecker');
      const rows = await db
        .select({
          actorUserId: auditLog.actorUserId,
          metadata: auditLog.metadata,
        })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, 'approval.refused'),
            sql`${auditLog.metadata}->>'requestId' = ${request.id}`,
          ),
        );
      expect(rows.map((row) => (row.metadata as { attempted: string }).attempted).sort()).toEqual([
        'approve',
        'reject',
        'send_back',
      ]);
      expect(rows.every((row) => row.actorUserId === uid('hradmin'))).toBe(true);
      expect(rows[0]!.metadata).toMatchObject({ code: 'errors.approvals.subjectChecker' });
    });

    it('audits an engine re-route as the system, not the user who caused it', async () => {
      const request = await submit('employee', 'test.subject_fallback', person.get('payroll')!);
      const [row] = await db
        .select({ actorType: auditLog.actorType, actorUserId: auditLog.actorUserId })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, 'approval.reassign'),
            sql`${auditLog.metadata}->>'requestId' = ${request.id}`,
          ),
        );
      expect(row).toEqual({ actorType: 'system', actorUserId: null });
    });

    it('keeps the subject on resubmit when the new facts name none', async () => {
      const request = await submit('payroll', 'leave.request', person.get('hradmin')!);
      await r.as('hrexec', (s) => sendBackRequest(s, request.id, { comment: 'Add the dates' }));
      const again = await r.as('payroll', (s) =>
        resubmitRequest(s, request.id, { facts: { legalEntityId: t.id('entity:DHE') } }),
      );
      expect(again.subjectId).toBe(person.get('hradmin'));
      expect(await pendingApprovers(request.id)).toEqual([uid('hrexec')]);
      await refusedAll('hradmin', request.id, 'errors.approvals.subjectChecker');
    });

    it('protects a person who had no login when the request was made and got one later', async () => {
      const [joiner] = await db
        .insert(people)
        .values({ orgId: t.orgId, fullName: 'Nisha Demo-Kapoor' })
        .returning({ id: people.id });
      const request = await submit('payroll', 'people.bank_change', joiner!.id);
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin'), uid('hrexec')].sort());
      // The joiner's login turns out to be hrexec's: move the link (hrexec's own record first).
      await db
        .update(people)
        .set({ userId: null })
        .where(eq(people.id, person.get('hrexec')!));
      await db
        .update(people)
        .set({ userId: uid('hrexec') })
        .where(eq(people.id, joiner!.id));
      try {
        expect(await inboxIds('hrexec')).not.toContain(request.id);
        await refusedAll('hrexec', request.id, 'errors.approvals.subjectChecker');
        await runSlaSweep(db, { now: new Date() });
        expect(await pendingApprovers(request.id)).toEqual([uid('hradmin')]);
      } finally {
        await db.update(people).set({ userId: null }).where(eq(people.id, joiner!.id));
        await db
          .update(people)
          .set({ userId: uid('hrexec') })
          .where(eq(people.id, person.get('hrexec')!));
      }
    });

    it('refuses at decision the subject the entity names now (a seat holder changed after proposal)', async () => {
      // The stored subject is the employee; the entity says hradmin holds the seat now.
      await entity(
        'test.subject_current',
        'hr_admin',
        'hr_admin',
        'optional',
        {},
        {
          currentSubjects: async () => [person.get('hradmin')!],
        },
      );
      const request = await submit('payroll', 'test.subject_current', person.get('employee')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('hrexec')]);
      // Simulate the holder changing after assignment: hradmin got a row before the change.
      await staleRow(request.id, uid('hradmin'));
      // The inbox agrees with the decision: not actionable for the subject now, still for others.
      expect(await inboxIds('hradmin')).not.toContain(request.id);
      const counts = await r.as('hradmin', (s) => inboxCounts(s));
      expect(
        counts.byEntityType.find((row) => row.entityType === 'test.subject_current'),
      ).toBeUndefined();
      expect((await r.as('hradmin', (s) => getRequestDetail(s, request.id))).can.decide).toBe(
        false,
      );
      expect(await inboxIds('hrexec')).toContain(request.id);
      await refusedAll('hradmin', request.id, 'errors.approvals.subjectChecker');
      expect((await r.as('hrexec', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('escalates past a subject who is the only escalation target, to the fallback role', async () => {
      const t0 = new Date('2026-08-03T04:00:00Z');
      const request = await submit(
        'employee',
        'test.subject_escalate_only',
        person.get('director')!,
        {
          now: t0,
        },
      );
      await runSlaSweep(db, { now: new Date(t0.getTime() + 2 * HOUR) });
      await runSlaSweep(db, { now: new Date(t0.getTime() + 4 * HOUR) });
      const escalate = (await trailOf(request.id)).find((row) => row.action === 'escalate');
      expect(escalate?.metadata).toEqual({
        escalatedTo: [uid('hradmin'), uid('hrexec')].sort(),
        reason: 'subjectExcluded',
        route: 'fallback',
      });
      expect(await assignedEver(request.id)).not.toContain(uid('director'));
    });
  });

  /*
   * One state for "nobody else can approve", whichever separate-user rule emptied the step: a
   * request made by its own subject, or one the maker (or an earlier approver) holds the step of
   * alone, goes to the fallback role, then to administrators who may read it (never the maker,
   * never the subject), then waits with the reason, the notice and the banner.
   */
  describe('nobody else can approve, whichever rule emptied the step', () => {
    const HOUR = 3_600_000;
    const unassignedOf = async (requestId: string) =>
      (await trailOf(requestId)).filter((row) => row.action === 'step_unassigned');

    beforeAll(async () => {
      await entity('test.self_nobody', 'admin', 'admin');
      await entity(
        'test.self_sealed',
        'director',
        'director',
        'person',
        {},
        {
          readPermission: 'test.sealed.read',
        },
      );
      await entity('test.self_delegate', 'payroll', 'payroll');
      await entity(
        'test.self_delegate_sealed',
        'director',
        'director',
        'person',
        {},
        {
          readPermission: 'test.sealed.read',
        },
      );
      await entity('test.self_resubmit', 'payroll', 'payroll');
      await entity('test.self_escalate', 'hr_admin', 'payroll', 'person', {
        steps: [
          {
            name: 'Decide',
            approver: { kind: 'role', ref: 'hr_admin' },
            slaHours: 1,
            escalateAfterHours: 1,
            escalateTo: { kind: 'role', ref: 'payroll' },
          },
        ],
      });
      await entity(
        'test.self_current',
        'payroll',
        'payroll',
        'optional',
        {},
        {
          currentSubjects: async () => [person.get('payroll')!],
        },
      );
      await entity(
        'test.maker_sealed',
        'director',
        'director',
        'person',
        {},
        {
          readPermission: 'test.sealed.read',
        },
      );
      await entity('test.escalate_assigned', 'hr_admin', 'hr_admin', 'person', {
        steps: [
          {
            name: 'Decide',
            approver: { kind: 'role', ref: 'hr_admin' },
            slaHours: 1,
            escalateAfterHours: 1,
            escalateTo: { kind: 'role', ref: 'hr_admin' },
          },
        ],
      });
      await entity('test.repeat_allowed', 'payroll', 'payroll', 'person', {
        allowRepeatApprover: true,
        steps: [
          { name: 'Check', approver: { kind: 'role', ref: 'payroll' } },
          { name: 'Confirm', approver: { kind: 'role', ref: 'payroll' } },
        ],
      });
      await entity('test.submitter_only', 'payroll', 'payroll');
      await entity('test.read_only_admin', 'payroll', 'payroll');
      await entity(
        'test.sweep_nobody',
        'director',
        'director',
        'person',
        {
          steps: [
            {
              name: 'Decide',
              approver: { kind: 'role', ref: 'director' },
              slaHours: 1,
              escalateAfterHours: 1,
            },
          ],
        },
        { readPermission: 'test.sealed.read' },
      );
      await entity('test.earlier_approver', 'payroll', 'payroll', 'person', {
        steps: [
          { name: 'Check', approver: { kind: 'role', ref: 'payroll' } },
          { name: 'Confirm', approver: { kind: 'role', ref: 'payroll' } },
        ],
      });
    });

    it('a self-request whose maker is the only administrator waits, says why and tells the maker', async () => {
      // The administrator (no person record: named by user id) asks about themself; the step and
      // the fallback role are theirs alone.
      const request = await submit('admin', 'test.self_nobody', uid('admin'));
      expect(request.status).toBe('pending');
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect((await unassignedOf(request.id)).map((row) => row.metadata)).toEqual([
        { fallbackRoleKey: 'admin', reason: 'noOtherApprover' },
      ]);
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([
        uid('admin'),
      ]);
      const seen = await r.as('admin', (s) => getRequestDetail(s, request.id));
      expect(seen.noOtherApprover).toBe(true);
      expect(seen.can.withdraw).toBe(true);
      expect(seen.can.decide).toBe(false);
    });

    it('a self-request on a kind no administrator may read waits with the reason (no eligible administrator)', async () => {
      // The director holds the step and fallback role alone and asks about themself; the
      // administrator lacks the entity's read permission.
      const request = await submit('director', 'test.self_sealed', person.get('director')!);
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect(await assignedEver(request.id)).toEqual([]);
      expect((await unassignedOf(request.id)).at(-1)?.metadata).toEqual({
        fallbackRoleKey: 'director',
        reason: 'noOtherApprover',
      });
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([
        uid('director'),
      ]);
      expect((await r.as('director', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        true,
      );
    });

    it("a self-request never reaches the maker's delegate, and still goes to the administrators", async () => {
      // The payroll officer (the only payroll holder) delegates to hrexec, then asks about themself.
      await r.as('payroll', (s) =>
        createDelegation(s, {
          delegateId: uid('hrexec'),
          startsOn: '2020-01-01',
          endsOn: '2099-12-31',
          entityTypes: ['test.self_delegate'],
        }),
      );
      const request = await submit('payroll', 'test.self_delegate', person.get('payroll')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('admin')]);
      expect(await assignedEver(request.id)).not.toContain(uid('hrexec'));
      expect(await inboxIds('hrexec')).not.toContain(request.id);
      // Nothing is assigned to the maker, so the delegate has nothing to act on.
      await refusedAll('hrexec', request.id, 'errors.approvals.notAnApprover', uid('payroll'));
      // Even a row that reaches the delegator (as the old engine could have made) is never
      // reachable through the delegation: it is held by the maker and subject.
      await db.execute(sql`
        insert into approval_assignments (org_id, request_id, request_step_id, approver_id, source)
        select org_id, request_id, request_step_id, ${uid('payroll')}::uuid, 'rule'
          from approval_assignments where request_id = ${request.id}::uuid limit 1`);
      expect(await pendingApprovers(request.id)).toEqual([uid('admin'), uid('payroll')].sort());
      expect(await inboxIds('hrexec')).not.toContain(request.id);
      await refusedAll('hrexec', request.id, 'errors.approvals.notAnApprover', uid('payroll'));
      await refusedAll('hrexec', request.id, 'errors.approvals.notAnApprover');
      expect((await r.as('admin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('a self-request with a delegate and no eligible administrator waits with the reason', async () => {
      await r.as('director', (s) =>
        createDelegation(s, {
          delegateId: uid('hrexec'),
          startsOn: '2020-01-01',
          endsOn: '2099-12-31',
          entityTypes: ['test.self_delegate_sealed'],
        }),
      );
      const request = await submit(
        'director',
        'test.self_delegate_sealed',
        person.get('director')!,
      );
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect((await unassignedOf(request.id)).at(-1)?.metadata).toEqual({
        fallbackRoleKey: 'director',
        reason: 'noOtherApprover',
      });
      expect(await inboxIds('hrexec')).not.toContain(request.id);
      expect((await r.as('director', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        true,
      );
    });

    it('a resubmitted self-request goes to the administrators again', async () => {
      const request = await submit('payroll', 'test.self_resubmit', person.get('payroll')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('admin')]);
      await r.as('admin', (s) => sendBackRequest(s, request.id, { comment: 'Add the dates' }));
      const again = await r.as('payroll', (s) => resubmitRequest(s, request.id));
      expect(again.subjectId).toBe(person.get('payroll'));
      expect(await pendingApprovers(request.id)).toEqual([uid('admin')]);
      const routes = (await trailOf(request.id)).filter((row) => row.action === 'reassign');
      expect(routes.map((row) => row.metadata)).toEqual([
        { reason: 'subjectExcluded', route: 'admin', toUserIds: [uid('admin')] },
        { reason: 'subjectExcluded', route: 'admin', toUserIds: [uid('admin')] },
      ]);
      expect((await r.as('admin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('a resubmitted self-request with nobody left waits again with the reason and a new notice', async () => {
      const request = await submit('admin', 'test.self_nobody', uid('admin'));
      // Another administrator of approvals adds someone, who sends it back.
      await r.as('hradmin', (s) =>
        reassignApproval(s, { requestId: request.id, toUserId: uid('hrexec') }),
      );
      expect((await r.as('admin', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        false,
      );
      await r.as('hrexec', (s) => sendBackRequest(s, request.id, { comment: 'Add the dates' }));
      await r.as('admin', (s) => resubmitRequest(s, request.id));
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect((await unassignedOf(request.id)).map((row) => row.metadata)).toEqual([
        { fallbackRoleKey: 'admin', reason: 'noOtherApprover' },
        { fallbackRoleKey: 'admin', reason: 'noOtherApprover' },
      ]);
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([
        uid('admin'),
        uid('admin'),
      ]);
      expect((await r.as('admin', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        true,
      );
    });

    it('never escalates a step that still has assignees to the administrators; records it once', async () => {
      // hr_admin holds the step; escalation goes to payroll, whose only holder is the maker and
      // subject (and is the fallback role too). Someone is assigned, so nobody is missing.
      const t0 = new Date('2026-09-01T04:00:00Z');
      const request = await submit('payroll', 'test.self_escalate', person.get('payroll')!, {
        now: t0,
      });
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin'), uid('hrexec')].sort());
      for (const hours of [2, 4, 6, 8]) {
        await runSlaSweep(db, { now: new Date(t0.getTime() + hours * HOUR) });
      }
      const escalations = (await trailOf(request.id)).filter((row) => row.action === 'escalate');
      expect(escalations.map((row) => row.metadata)).toEqual([
        { escalatedTo: [], reason: 'noEligibleTarget' },
      ]);
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin'), uid('hrexec')].sort());
      expect(await assignedEver(request.id)).not.toContain(uid('admin'));
      expect(await assignedEver(request.id)).not.toContain(uid('payroll'));
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([]);
    });

    it('never widens an escalation whose target is already assigned to the administrators', async () => {
      const t0 = new Date('2026-09-02T04:00:00Z');
      const request = await submit('employee', 'test.escalate_assigned', person.get('director')!, {
        now: t0,
      });
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin'), uid('hrexec')].sort());
      await runSlaSweep(db, { now: new Date(t0.getTime() + 2 * HOUR) });
      await runSlaSweep(db, { now: new Date(t0.getTime() + 4 * HOUR) });
      const escalations = (await trailOf(request.id)).filter((row) => row.action === 'escalate');
      expect(escalations.map((row) => row.metadata)).toEqual([
        { escalatedTo: [], reason: 'noEligibleTarget' },
      ]);
      expect(await assignedEver(request.id)).not.toContain(uid('admin'));
    });

    it('treats the subject the entity names now (currentSubjects) as the subject when it is the maker', async () => {
      // No subject in the facts; the entity says the maker is the person it is about now.
      const request = await submit('payroll', 'test.self_current', null);
      expect(await pendingApprovers(request.id)).toEqual([uid('admin')]);
      expect((await trailOf(request.id)).at(-1)?.metadata).toEqual({
        reason: 'subjectExcluded',
        route: 'admin',
        toUserIds: [uid('admin')],
      });
    });

    it('the maker rule alone, with no eligible administrator: waits, says why and tells the maker', async () => {
      // The director (the only director) raises a request about the employee on a kind the
      // administrator may not read.
      const request = await submit('director', 'test.maker_sealed', person.get('employee')!);
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect((await unassignedOf(request.id)).at(-1)?.metadata).toEqual({
        fallbackRoleKey: 'director',
        reason: 'noOtherApprover',
      });
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([
        uid('director'),
      ]);
      expect((await r.as('director', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        true,
      );
    });

    it('an earlier approver who holds the next step alone sends it to the administrators', async () => {
      const request = await submit('employee', 'test.earlier_approver', person.get('director')!);
      expect(await pendingApprovers(request.id)).toEqual([uid('payroll')]);
      await r.as('payroll', (s) => approveRequest(s, request.id));
      expect(await pendingApprovers(request.id)).toEqual([uid('admin')]);
      expect((await trailOf(request.id)).at(-1)?.metadata).toEqual({
        reason: 'separateUser',
        route: 'admin',
        toUserIds: [uid('admin')],
      });
      // The earlier approver cannot take the second step.
      await refusedAll('payroll', request.id, 'errors.approvals.notAnApprover');
      expect((await r.as('admin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('keeps the earlier approver on the next step when the workflow allows repeats', async () => {
      const request = await submit('employee', 'test.repeat_allowed', person.get('director')!);
      await r.as('payroll', (s) => approveRequest(s, request.id));
      expect(await pendingApprovers(request.id)).toEqual([uid('payroll')]);
      expect((await trailOf(request.id)).map((row) => row.action)).not.toContain('reassign');
      expect((await r.as('payroll', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('the submitter rule alone sends the step to the administrators', async () => {
      // The payroll officer (the only payroll holder) submits for the employee, about the director.
      const request = await r.as('payroll', (s) =>
        submitForApproval(s, {
          entityType: 'test.submitter_only',
          entityId: randomUUID(),
          makerId: uid('employee'),
          title: 'Request about a person',
          facts: { legalEntityId: t.id('entity:DHE'), subjectId: person.get('director')! },
        }),
      );
      expect(request.submittedBy).toBe(uid('payroll'));
      expect(await pendingApprovers(request.id)).toEqual([uid('admin')]);
      expect((await trailOf(request.id)).at(-1)?.metadata).toEqual({
        reason: 'separateUser',
        route: 'admin',
        toUserIds: [uid('admin')],
      });
      const error = await errorOf(r.as('payroll', (s) => approveRequest(s, request.id)));
      expect(codeOf(error)).toBe('errors.approvals.makerChecker');
      expect((await r.as('admin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('writes one "nobody assigned" entry and one notice per round, however many sweeps run', async () => {
      const t0 = new Date('2026-09-03T04:00:00Z');
      const request = await submit('director', 'test.sweep_nobody', person.get('director')!, {
        now: t0,
      });
      for (const hours of [2, 4, 6, 8]) {
        await runSlaSweep(db, { now: new Date(t0.getTime() + hours * HOUR) });
      }
      expect(await unassignedOf(request.id)).toHaveLength(1);
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([
        uid('director'),
      ]);
      expect((await trailOf(request.id)).filter((row) => row.action === 'escalate')).toHaveLength(
        1,
      );
      expect((await r.as('director', (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
        true,
      );
    });

    it('never routes to an administrator who may read but not manage approvals (maker and subject cases)', async () => {
      const [adminRole] = await db
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.orgId, t.orgId), eq(roles.key, 'admin')));
      const swap = async (from: string, to: string) => {
        await db
          .delete(rolePermissions)
          .where(
            and(eq(rolePermissions.roleId, adminRole!.id), eq(rolePermissions.permission, from)),
          );
        await db
          .insert(rolePermissions)
          .values({ orgId: t.orgId, roleId: adminRole!.id, permission: to });
      };
      // The administrator keeps reading approvals but loses manage.
      await swap('approvals.*', 'approvals.request.read');
      try {
        // Maker rule: the payroll officer holds the step alone.
        const byMaker = await submit('payroll', 'test.read_only_admin', person.get('director')!);
        // Subject rule: the director holds the step and fallback alone and is the subject.
        const bySubject = await submit('employee', 'test.subject_admin', person.get('director')!);
        for (const [request, fallbackRoleKey, maker] of [
          [byMaker, 'payroll', 'payroll'],
          [bySubject, 'director', 'employee'],
        ] as const) {
          expect(await assignedEver(request.id)).toEqual([]);
          expect((await unassignedOf(request.id)).at(-1)?.metadata).toEqual({
            fallbackRoleKey,
            reason: 'noOtherApprover',
          });
          expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([
            uid(maker),
          ]);
          expect((await r.as(maker, (s) => getRequestDetail(s, request.id))).noOtherApprover).toBe(
            true,
          );
        }
      } finally {
        await swap('approvals.request.read', 'approvals.*');
      }
    });

    it('leaves a step nobody holds at all (a configuration gap) waiting without the reason', async () => {
      await entity('test.nobody_holds', 'director', 'no_such_role', 'person', {
        steps: [{ name: 'Unknown', approver: { kind: 'resolver', ref: 'not_registered' } }],
      });
      const request = await submit('employee', 'test.nobody_holds', person.get('director')!);
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect((await unassignedOf(request.id)).at(-1)?.metadata).toEqual({
        fallbackRoleKey: 'no_such_role',
      });
      expect(await eventsFor(request.id, 'approvals.request.no_other_approver')).toEqual([]);
    });
  });

  /*
   * `hiddenFromSubject` (WP-54, a termination): while a request of such a type is open, the person
   * it is about gets nothing of it from any engine read, whatever they hold (the requests' own
   * reading permission, `approvals.request.read`, managing approvals), unless they made it. Once
   * decided, the ordinary reads apply. An entity without the option is unchanged.
   */
  describe('requests hidden from their subject', () => {
    const HIDDEN = 'test.hidden_exit';
    const READ = 'test.hidden_exit.read';

    beforeAll(async () => {
      defineApprovalEntity({
        entityType: HIDDEN,
        subject: 'person',
        readPermission: READ,
        hiddenFromSubject: true,
      });
      await insertWorkflowVersion(db, t.orgId, ONE_STEP(HIDDEN, 'hr_admin', 'admin'));
      // Payroll holds the entity's own reading permission (and not approvals.request.read).
      await db
        .insert(rolePermissions)
        .values({ orgId: t.orgId, roleId: t.id('role:payroll'), permission: READ })
        .onConflictDoNothing();
    });

    /** Everything the engine reads for `key` about one request. */
    const seen = async (key: string, requestId: string) => {
      const detail = await errorOf(r.as(key, (s) => getRequestDetail(s, requestId)));
      // Search itself needs `approvals.request.read`: without it there is nothing to find.
      const search = await r
        .as(key, (s) => searchRequests(s, { limit: 500 }))
        .catch((error: unknown) => {
          if (error instanceof AccessDeniedError) return [];
          throw error;
        });
      return {
        detail: detail instanceof NotFoundError ? 'not found' : 'visible',
        search: search.some((row) => row.id === requestId),
        inbox: (await inboxIds(key)).includes(requestId),
      };
    };
    const NOTHING = { detail: 'not found', search: false, inbox: false };

    it.each([
      ['director', 'holds approvals.request.read'],
      ['payroll', 'holds the entity’s own reading permission'],
      ['hradmin', 'manages approvals and holds the deciding role'],
    ])('a subject who %s (%s) sees nothing while it is open', async (key) => {
      const counts = await r.as(key, (s) => inboxCounts(s));
      const request = await submit('employee', HIDDEN, person.get(key)!);
      expect(await seen(key, request.id)).toEqual(NOTHING);
      expect(await r.as(key, (s) => inboxCounts(s))).toEqual(counts);
      // Someone else who may read it still does.
      const other = key === 'director' ? 'hradmin' : 'director';
      expect((await seen(other, request.id)).detail).toBe('visible');
    });

    it('stays hidden when sent back, and the ordinary reads apply once it is approved', async () => {
      const request = await submit('employee', HIDDEN, person.get('director')!);
      await r.as('hradmin', (s) => sendBackRequest(s, request.id, { comment: 'Add the dates' }));
      expect(await seen('director', request.id)).toEqual(NOTHING);
      await r.as('employee', (s) => resubmitRequest(s, request.id));
      const approver = (await pendingApprovers(request.id))[0]!;
      const key = approver === uid('hradmin') ? 'hradmin' : 'hrexec';
      await r.as(key, (s) => approveRequest(s, request.id));
      expect((await seen('director', request.id)).detail).toBe('visible');
      expect((await seen('director', request.id)).search).toBe(true);
    });

    it('stays hidden when rejected', async () => {
      const request = await submit('employee', HIDDEN, person.get('director')!);
      const approver = (await pendingApprovers(request.id))[0]!;
      const key = approver === uid('hradmin') ? 'hradmin' : 'hrexec';
      await r.as(key, (s) => rejectRequest(s, request.id, { comment: 'Not this time' }));
      expect(await seen('director', request.id)).toEqual(NOTHING);
    });

    it('neither search nor a count of it grows for a subject who reads requests', async () => {
      const count = async () =>
        (await r.as('director', (s) => searchRequests(s, { limit: 500 }))).length;
      const before = await count();
      await submit('employee', HIDDEN, person.get('director')!);
      expect(await count()).toBe(before);
      // The same about an entity without the option is found: the option is what hides it.
      await submit('employee', 'leave.request', person.get('director')!);
      expect(await count()).toBe(before + 1);
    });

    it('a subject who made the request (a resignation) still sees it', async () => {
      const request = await submit('director', HIDDEN, person.get('director')!);
      const view = await seen('director', request.id);
      expect(view.detail).toBe('visible');
      expect(view.search).toBe(true);
      expect(view.inbox).toBe(false);
    });

    it('a subject given as a user id is hidden too', async () => {
      const request = await submit('employee', HIDDEN, uid('director'));
      expect(await seen('director', request.id)).toEqual(NOTHING);
    });

    it('an entity without the option is unchanged: its subject who may read requests sees it', async () => {
      const request = await submit('employee', 'leave.request', person.get('director')!);
      const view = await seen('director', request.id);
      expect(view.detail).toBe('visible');
      expect(view.search).toBe(true);
      expect(view.inbox).toBe(false);
    });
  });
});
