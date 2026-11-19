import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, sql } from '@solarhr/db/orm';
import {
  approvalActions,
  approvalAssignments,
  approvalRequestSteps,
  auditLog,
  notifications,
  orgs,
  type Database,
} from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import type { Actor } from '../access/actor';
import { SensitiveContentError } from '../notifications/guard';
import { createDelegation, revokeDelegation } from './delegations';
import {
  approveRequest,
  reassignApproval,
  rejectRequest,
  resubmitRequest,
  sendBackRequest,
  submitForApproval,
  withdrawRequest,
} from './engine';
import {
  getRequestDetail,
  inboxCounts,
  listInbox,
  listMyRequests,
  searchRequests,
} from './queries';
import { defineApprovalEntity, registerApproverResolver } from './registry';
import { insertWorkflowVersion, saveWorkflow } from './workflows';
import {
  CLAIM,
  createClaimsTable,
  createClaimWorkflow,
  outcomes,
  runner,
  WORKFLOW_START,
} from './test-fixture';

const gate = await databaseTestGate();

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe.skipIf(!gate.available)('approval engine (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let r: ReturnType<typeof runner>;
  const uid = (key: string) => t.userId(key);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    r = runner(t);
    await createClaimsTable(db);
    await createClaimWorkflow(t);
  });
  afterAll(() => t?.drop());

  const stepsOf = (requestId: string) =>
    db
      .select({
        round: approvalRequestSteps.round,
        name: approvalRequestSteps.name,
        status: approvalRequestSteps.status,
      })
      .from(approvalRequestSteps)
      .where(eq(approvalRequestSteps.requestId, requestId))
      .orderBy(asc(approvalRequestSteps.round), asc(approvalRequestSteps.stepOrder));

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

  const trailOf = async (requestId: string) =>
    (
      await db
        .select()
        .from(approvalActions)
        .where(eq(approvalActions.requestId, requestId))
        .orderBy(asc(approvalActions.seq))
    ).map((row) => row.action);

  describe('attaching a module entity', () => {
    it('goes through submit → approve → approve with one call and runs the approved handler', async () => {
      const { claimId, request } = await r.submitClaim('employee');
      expect(request.status).toBe('pending');
      expect((await stepsOf(request.id)).map((s) => [s.name, s.status])).toEqual([
        ['Manager', 'active'],
        ['Director', 'waiting'],
        ['HR', 'skipped'],
        ['Finance', 'skipped'],
      ]);
      // The hiring manager holds the role for department ENG, which covers this request.
      expect(await pendingApprovers(request.id)).toEqual([uid('manager')]);

      const inbox = await r.as('manager', (s) => inboxCounts(s));
      expect(inbox.byEntityType).toContainEqual({ entityType: CLAIM, count: 1 });

      const afterFirst = await r.as('manager', (s) =>
        approveRequest(s, request.id, { comment: 'ok' }),
      );
      expect(afterFirst.status).toBe('pending');
      expect(await pendingApprovers(request.id)).toEqual([uid('director')]);

      const final = await r.as('director', (s) => approveRequest(s, request.id));
      expect(final.status).toBe('approved');
      expect(final.decidedAt).not.toBeNull();
      expect(await r.claimStatus(claimId)).toBe('approved');
      expect(outcomes).toContainEqual({ kind: 'approved', requestId: request.id, comment: null });

      expect(await trailOf(request.id)).toEqual([
        'submit',
        'step_skipped',
        'step_skipped',
        'approve',
        'approve',
      ]);
      const detail = await r.as('employee', (s) => getRequestDetail(s, request.id));
      expect(detail.trail.map((row) => [row.action, row.actorName])).toEqual([
        ['submit', 'Sameer Demo-Patil'],
        ['step_skipped', 'Sameer Demo-Patil'],
        ['step_skipped', 'Sameer Demo-Patil'],
        ['approve', 'Farhan Demo-Sheikh'],
        ['approve', 'Ananya Demo-Sen'],
      ]);
      expect(detail.trail[3]!.comment).toBe('ok');

      // Notifications: assigned to each approver, approved to the maker.
      const events = await db
        .select({ userId: notifications.userId, eventKey: notifications.eventKey })
        .from(notifications)
        .where(sql`${notifications.link}->>'entityId' = ${request.id}`);
      expect(events).toEqual(
        expect.arrayContaining([
          { userId: uid('manager'), eventKey: 'approvals.request.assigned' },
          { userId: uid('director'), eventKey: 'approvals.request.assigned' },
          { userId: uid('employee'), eventKey: 'approvals.request.approved' },
        ]),
      );
    });

    it('rejects and runs the rejected handler', async () => {
      const { claimId, request } = await r.submitClaim('employee');
      const rejected = await r.as('manager', (s) =>
        rejectRequest(s, request.id, { comment: 'Not budgeted' }),
      );
      expect(rejected.status).toBe('rejected');
      expect(await r.claimStatus(claimId)).toBe('rejected');
      expect((await stepsOf(request.id)).map((s) => s.status)).toEqual([
        'rejected',
        'cancelled',
        'skipped',
        'skipped',
      ]);
      expect(await pendingApprovers(request.id)).toEqual([]);
      // The director reads every request (approvals.request.read) but it is no longer pending.
      expect(await errorOf(r.as('director', (s) => approveRequest(s, request.id)))).toBeInstanceOf(
        ConflictError,
      );
    });

    it('sends back with a required comment, then the maker resubmits in a new round', async () => {
      const { claimId, request } = await r.submitClaim('employee');
      expect(
        await errorOf(r.as('manager', (s) => sendBackRequest(s, request.id, { comment: '  ' }))),
      ).toBeInstanceOf(ValidationError);

      const sentBack = await r.as('manager', (s) =>
        sendBackRequest(s, request.id, { comment: 'Attach the bill' }),
      );
      expect(sentBack.status).toBe('sent_back');
      expect(await r.claimStatus(claimId)).toBe('draft');
      expect(outcomes).toContainEqual({
        kind: 'sent_back',
        requestId: request.id,
        comment: 'Attach the bill',
      });

      // Only the maker may resubmit; the new round starts at step 1 with new facts.
      expect(await errorOf(r.as('manager', (s) => resubmitRequest(s, request.id)))).toBeInstanceOf(
        AccessDeniedError,
      );
      const again = await r.as('employee', (s) =>
        resubmitRequest(s, request.id, {
          facts: {
            amountPaise: 100n,
            grade: 'G3',
            departmentId: t.id('department:ENG'),
            legalEntityId: t.id('entity:DHE'),
          },
        }),
      );
      expect(again).toMatchObject({ status: 'pending', round: 2 });
      expect((await stepsOf(request.id)).filter((s) => s.round === 2).map((s) => s.status)).toEqual(
        ['active', 'skipped', 'skipped', 'skipped'],
      );
      const done = await r.as('manager', (s) => approveRequest(s, request.id));
      expect(done.status).toBe('approved');
      expect(await trailOf(request.id)).toEqual([
        'submit',
        'step_skipped',
        'step_skipped',
        'send_back',
        'resubmit',
        'step_skipped',
        'step_skipped',
        'step_skipped',
        'approve',
      ]);
    });

    it('lets only the maker withdraw', async () => {
      const { claimId, request } = await r.submitClaim('employee');
      expect(await errorOf(r.as('manager', (s) => withdrawRequest(s, request.id)))).toBeInstanceOf(
        AccessDeniedError,
      );
      const withdrawn = await r.as('employee', (s) =>
        withdrawRequest(s, request.id, { comment: 'Raised twice' }),
      );
      expect(withdrawn.status).toBe('withdrawn');
      expect(await r.claimStatus(claimId)).toBe('withdrawn');
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect(await errorOf(r.as('employee', (s) => withdrawRequest(s, request.id)))).toBeInstanceOf(
        ConflictError,
      );
    });

    it('refuses a second open request for the same record and unknown entity types', async () => {
      const { claimId } = await r.submitClaim('employee');
      const maker = await t.actor('employee');
      expect(
        await errorOf(
          r.as('employee', (s) =>
            submitForApproval(s, {
              entityType: CLAIM,
              entityId: claimId,
              makerId: maker.userId!,
              title: 'Again',
            }),
          ),
        ),
      ).toBeInstanceOf(ConflictError);
      expect(
        await errorOf(
          r.as('employee', (s) =>
            submitForApproval(s, {
              entityType: 'test.unknown',
              entityId: claimId,
              makerId: maker.userId!,
              title: 'X',
            }),
          ),
        ),
      ).toBeInstanceOf(ValidationError);
    });

    it('refuses titles that carry sensitive values', async () => {
      expect(
        await errorOf(r.submitClaim('employee', {}, { title: 'Claim for PAN ABCDE1234F' })),
      ).toBeInstanceOf(SensitiveContentError);
    });
  });

  describe('conditional steps', () => {
    const statuses = async (facts: Parameters<typeof r.submitClaim>[1]) => {
      const { request } = await r.submitClaim('employee', facts);
      return Object.fromEntries((await stepsOf(request.id)).map((s) => [s.name, s.status]));
    };

    it('applies the director step by amount (bigint paise) and skips it below the limit', async () => {
      expect((await statuses({ amountPaise: 5_000_000n })).Director).toBe('waiting');
      expect((await statuses({ amountPaise: 4_999_999n })).Director).toBe('skipped');
    });

    it('applies the HR step by grade', async () => {
      expect((await statuses({ amountPaise: 100n, grade: 'G8' })).HR).toBe('waiting');
      expect((await statuses({ amountPaise: 100n, grade: 'G2' })).HR).toBe('skipped');
    });

    it('applies the finance step by department', async () => {
      expect((await statuses({ amountPaise: 100n })).Finance).toBe('skipped');
      expect(
        (await statuses({ amountPaise: 100n, departmentId: t.id('department:FIN') })).Finance,
      ).toBe('waiting');
    });

    it('applies a step whose fact is missing (fail-safe)', async () => {
      expect((await statuses({ amountPaise: null })).Director).toBe('waiting');
    });

    it('uses the fallback role when the role has nobody in scope', async () => {
      // The hiring manager is scoped to ENG; nobody holds that role for Finance.
      const { request } = await r.submitClaim('employee', {
        amountPaise: 100n,
        departmentId: t.id('department:FIN'),
      });
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin')]);
      const [step] = await db
        .select()
        .from(approvalRequestSteps)
        .where(
          and(
            eq(approvalRequestSteps.requestId, request.id),
            eq(approvalRequestSteps.stepOrder, 1),
          ),
        );
      expect(step!.usedFallback).toBe(true);
    });
  });

  describe('maker-checker', () => {
    it('never assigns the maker, even when the maker holds the approver role', async () => {
      // The manager raises a claim: the Manager step resolves only to themself, so it falls back.
      const { request } = await r.submitClaim('manager', { amountPaise: 100n });
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin')]);
      const error = await errorOf(r.as('manager', (s) => approveRequest(s, request.id)));
      expect(error).toBeInstanceOf(AccessDeniedError);
      expect((error as AccessDeniedError).code).toBe('errors.approvals.makerChecker');
    });

    it('refuses the maker acting through a delegation', async () => {
      const { request } = await r.submitClaim('employee', { amountPaise: 100n });
      await r.as('manager', (s) =>
        createDelegation(s, {
          delegateId: uid('employee'),
          startsOn: '2020-01-01',
          endsOn: '2099-12-31',
        }),
      );
      try {
        const error = await errorOf(r.as('employee', (s) => approveRequest(s, request.id)));
        expect(error).toBeInstanceOf(AccessDeniedError);
        expect((error as AccessDeniedError).code).toBe('errors.approvals.makerChecker');
        // The maker's inbox never lists their own request, delegation or not.
        const inbox = await r.as('employee', (s) => listInbox(s));
        expect(inbox.map((item) => item.requestId)).not.toContain(request.id);
      } finally {
        await r.as('manager', async (s) => {
          const rows = await s.tx.execute<{ id: string }>(
            sql`select id from approval_delegations where delegate_id = ${uid('employee')}::uuid and revoked_at is null`,
          );
          for (const row of rows.rows) await revokeDelegation(s, row.id);
        });
      }
    });

    it('refuses reassigning to the maker, and a maker who is an admin cannot reassign', async () => {
      const { request } = await r.submitClaim('employee', { amountPaise: 100n });
      const error = await errorOf(
        r.as('admin', (s) =>
          reassignApproval(s, { requestId: request.id, toUserId: uid('employee') }),
        ),
      );
      expect((error as AccessDeniedError).code).toBe('errors.approvals.makerChecker');

      const own = await r.submitClaim('admin', { amountPaise: 100n });
      expect(
        await errorOf(
          r.as('admin', (s) =>
            reassignApproval(s, { requestId: own.request.id, toUserId: uid('director') }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
    });

    it('does not let one person approve the same request at two steps', async () => {
      defineApprovalEntity({ entityType: 'test.twice' });
      await insertWorkflowVersion(db, t.orgId, {
        entityType: 'test.twice',
        name: 'Director twice',
        effectiveFrom: WORKFLOW_START,
        fallbackRoleKey: 'hr_admin',
        steps: [
          { name: 'First', approver: { kind: 'role', ref: 'director' } },
          { name: 'Second', approver: { kind: 'role', ref: 'director' } },
        ],
      });
      const { request } = await r.submitClaim('employee', {}, { entityType: 'test.twice' });
      await r.as('director', (s) => approveRequest(s, request.id));
      // Step two resolves to the director, who already approved: the fallback role gets it.
      expect(await pendingApprovers(request.id)).toEqual([uid('hradmin')]);
      expect(await errorOf(r.as('director', (s) => approveRequest(s, request.id)))).toBeInstanceOf(
        AccessDeniedError,
      );
      const error = await errorOf(
        r.as('admin', (s) =>
          reassignApproval(s, { requestId: request.id, toUserId: uid('director') }),
        ),
      );
      expect((error as AccessDeniedError).code).toBe('errors.approvals.alreadyApproved');
      expect((await r.as('hradmin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });
  });

  describe('delegation', () => {
    // Business dates in Asia/Kolkata; 06:30 UTC is noon in India.
    const day = (date: string) => new Date(`${date}T06:30:00Z`);

    it('works only inside its dates, shows "on behalf of", and never chains', async () => {
      const { request } = await r.submitClaim(
        'employee',
        { amountPaise: 100n },
        { now: day('2026-01-08') },
      );
      const delegation = await r.as('manager', (s) =>
        createDelegation(s, {
          delegateId: uid('interviewer'),
          startsOn: '2026-01-10',
          endsOn: '2026-01-12',
          entityTypes: [CLAIM],
        }),
      );
      // The interviewer passes it on to payroll: a second hop gives payroll nothing.
      await r.as('interviewer', (s) =>
        createDelegation(s, {
          delegateId: uid('payroll'),
          startsOn: '2026-01-10',
          endsOn: '2026-01-12',
        }),
      );

      const before = await errorOf(
        r.as('interviewer', (s) => approveRequest(s, request.id, {}, { now: day('2026-01-09') })),
      );
      expect(before).toBeInstanceOf(NotFoundError);
      const after = await errorOf(
        r.as('interviewer', (s) => approveRequest(s, request.id, {}, { now: day('2026-01-13') })),
      );
      expect(after).toBeInstanceOf(NotFoundError);
      const chained = await errorOf(
        r.as('payroll', (s) => approveRequest(s, request.id, {}, { now: day('2026-01-11') })),
      );
      expect(chained).toBeInstanceOf(NotFoundError);

      const inbox = await r.as('interviewer', (s) => listInbox(s, { at: day('2026-01-11') }));
      expect(inbox.find((item) => item.requestId === request.id)?.onBehalfOfId).toBe(
        uid('manager'),
      );

      const approved = await r.as('interviewer', (s) =>
        approveRequest(s, request.id, {}, { now: day('2026-01-11') }),
      );
      expect(approved.status).toBe('approved');
      const detail = await r.as('employee', (s) => getRequestDetail(s, request.id));
      const approval = detail.trail.find((row) => row.action === 'approve')!;
      expect(approval).toMatchObject({
        actorName: 'Lakshmi Demo-Menon',
        onBehalfOfName: 'Farhan Demo-Sheikh',
      });

      // Creating and revoking delegations is audited.
      await r.as('manager', (s) => revokeDelegation(s, delegation.id));
      const audits = await db
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(eq(auditLog.entityId, delegation.id));
      expect(audits.map((a) => a.action).sort()).toEqual([
        'approvals.delegation.create',
        'approvals.delegation.revoke',
      ]);
    });

    it('refuses self-delegation and reversed dates', async () => {
      expect(
        await errorOf(
          r.as('manager', (s) =>
            createDelegation(s, {
              delegateId: uid('manager'),
              startsOn: '2026-01-01',
              endsOn: '2026-01-02',
            }),
          ),
        ),
      ).toBeInstanceOf(ValidationError);
      expect(
        await errorOf(
          r.as('manager', (s) =>
            createDelegation(s, {
              delegateId: uid('director'),
              startsOn: '2026-01-05',
              endsOn: '2026-01-02',
            }),
          ),
        ),
      ).toBeInstanceOf(ValidationError);
    });
  });

  describe('visibility and scope', () => {
    it('hides requests from users who are not maker, approver or reader in scope', async () => {
      const dhe = await r.submitClaim('employee', { amountPaise: 100n });
      const dhp = await r.submitClaim('employee', {
        amountPaise: 100n,
        legalEntityId: t.id('entity:DHP'),
      });
      // The interviewer is neither maker, approver nor reader.
      for (const id of [dhe.request.id, dhp.request.id]) {
        expect(await errorOf(r.as('interviewer', (s) => getRequestDetail(s, id)))).toBeInstanceOf(
          NotFoundError,
        );
        expect(await errorOf(r.as('interviewer', (s) => approveRequest(s, id)))).toBeInstanceOf(
          NotFoundError,
        );
      }
      // The HR executive reads requests of entity DHE only.
      await r.as('hrexec', (s) => getRequestDetail(s, dhe.request.id));
      expect(
        await errorOf(r.as('hrexec', (s) => getRequestDetail(s, dhp.request.id))),
      ).toBeInstanceOf(NotFoundError);
      const found = await r.as('hrexec', (s) => searchRequests(s, { entityType: CLAIM }));
      expect(found.map((row) => row.id)).toContain(dhe.request.id);
      expect(found.map((row) => row.id)).not.toContain(dhp.request.id);
      // A reader cannot act.
      expect(
        await errorOf(r.as('hrexec', (s) => approveRequest(s, dhe.request.id))),
      ).toBeInstanceOf(AccessDeniedError);
      // Another org never sees it, whatever its grants.
      const [other] = await db
        .insert(orgs)
        .values({ slug: `other-${Date.now()}`, name: 'Other (invented)', timezone: 'Asia/Kolkata' })
        .returning();
      const outsider: Actor = { ...(await t.actor('admin')), orgId: other!.id };
      expect(
        await errorOf(r.as(outsider, (s) => getRequestDetail(s, dhe.request.id))),
      ).toBeInstanceOf(NotFoundError);
    });

    it('lists my submitted requests', async () => {
      const mine = await r.as('employee', (s) => listMyRequests(s));
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((row) => row.makerId === uid('employee'))).toBe(true);
    });
  });

  describe('resolution', () => {
    it('uses a registered resolver, and never auto-approves an unresolvable step', async () => {
      registerApproverResolver('test_line_manager', async () => [uid('director')]);
      defineApprovalEntity({ entityType: 'test.orphan' });
      await insertWorkflowVersion(db, t.orgId, {
        entityType: 'test.orphan',
        name: 'Orphan',
        effectiveFrom: WORKFLOW_START,
        fallbackRoleKey: 'no_such_role',
        steps: [
          { name: 'Line manager', approver: { kind: 'resolver', ref: 'test_line_manager' } },
          { name: 'Unknown', approver: { kind: 'resolver', ref: 'not_registered' } },
        ],
      });
      const { request } = await r.submitClaim('employee', {}, { entityType: 'test.orphan' });
      expect(await pendingApprovers(request.id)).toEqual([uid('director')]);
      const afterFirst = await r.as('director', (s) => approveRequest(s, request.id));
      expect(afterFirst.status).toBe('pending');
      expect(await pendingApprovers(request.id)).toEqual([]);
      expect(await trailOf(request.id)).toContain('step_unassigned');

      // Nobody but a reassignment can move it; the admin adds an approver.
      expect(
        await errorOf(
          r.as('hrexec', (s) =>
            reassignApproval(s, { requestId: request.id, toUserId: uid('hradmin') }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      await r.as('admin', (s) =>
        reassignApproval(s, {
          requestId: request.id,
          toUserId: uid('hradmin'),
          comment: 'No approver found',
        }),
      );
      expect((await r.as('hradmin', (s) => approveRequest(s, request.id))).status).toBe('approved');
    });

    it('keeps requests in flight on the version they were submitted under', async () => {
      defineApprovalEntity({ entityType: 'test.versioned' });
      await insertWorkflowVersion(db, t.orgId, {
        entityType: 'test.versioned',
        name: 'v1',
        effectiveFrom: WORKFLOW_START,
        fallbackRoleKey: 'hr_admin',
        steps: [
          { name: 'A', approver: { kind: 'role', ref: 'director' } },
          { name: 'B', approver: { kind: 'role', ref: 'hr_admin' } },
        ],
      });
      const old = await r.submitClaim('employee', {}, { entityType: 'test.versioned' });
      const v2 = await r.as('hradmin', (s) =>
        saveWorkflow(s, {
          entityType: 'test.versioned',
          name: 'v2',
          effectiveFrom: new Date(),
          fallbackRoleKey: 'hr_admin',
          steps: [{ name: 'Only', approver: { kind: 'role', ref: 'payroll' } }],
        }),
      );
      expect(v2.version).toBe(2);
      await r.as('director', (s) => approveRequest(s, old.request.id));
      expect((await stepsOf(old.request.id)).map((s) => [s.name, s.status])).toEqual([
        ['A', 'approved'],
        ['B', 'active'],
      ]);
      const fresh = await r.submitClaim('employee', {}, { entityType: 'test.versioned' });
      expect((await stepsOf(fresh.request.id)).map((s) => s.name)).toEqual(['Only']);
      // Only workflow managers may change definitions.
      expect(
        await errorOf(
          r.as('manager', (s) =>
            saveWorkflow(s, {
              entityType: 'test.versioned',
              name: 'v3',
              effectiveFrom: new Date(),
              fallbackRoleKey: 'hr_admin',
              steps: [{ name: 'X', approver: { kind: 'role', ref: 'payroll' } }],
            }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
    });
  });

  it('writes an audit row for every trail entry, in the same transaction', async () => {
    const trail = await db
      .select({ requestId: approvalActions.requestId, action: approvalActions.action })
      .from(approvalActions);
    const audits = await db
      .select({
        requestId: sql<string>`${auditLog.metadata}->>'requestId'`,
        action: auditLog.action,
      })
      .from(auditLog)
      .where(sql`${auditLog.action} like 'approval.%'`);
    const key = (row: { requestId: string; action: string }) =>
      `${row.requestId}:${row.action.replace(/^approval\./, '')}`;
    expect(trail.length).toBeGreaterThan(20);
    expect(audits.map(key).sort()).toEqual(trail.map(key).sort());

    // A failing handler rolls back the decision together with its trail and audit rows.
    defineApprovalEntity({
      entityType: 'test.failing',
      onApproved: async () => {
        throw new Error('module failure');
      },
    });
    await insertWorkflowVersion(db, t.orgId, {
      entityType: 'test.failing',
      name: 'Failing',
      effectiveFrom: WORKFLOW_START,
      fallbackRoleKey: 'hr_admin',
      steps: [{ name: 'Only', approver: { kind: 'role', ref: 'director' } }],
    });
    const { request } = await r.submitClaim('employee', {}, { entityType: 'test.failing' });
    await expect(r.as('director', (s) => approveRequest(s, request.id))).rejects.toThrow(
      'module failure',
    );
    expect(await trailOf(request.id)).toEqual(['submit']);
    expect(await pendingApprovers(request.id)).toEqual([uid('director')]);
  });

  it('keeps the approval trail append-only', async () => {
    await expect(db.execute(sql`update approval_actions set comment = 'x'`)).rejects.toThrow();
    await expect(db.execute(sql`delete from approval_actions`)).rejects.toThrow();
  });
});
