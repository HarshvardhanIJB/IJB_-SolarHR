import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { approvalAssignments, orgs, people } from '@solarhr/db';
import { and, eq } from '@solarhr/db/orm';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  createClaimsTable,
  createClaimWorkflow,
  runner,
  CLAIM,
} from '@solarhr/core/testing/approvals';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

/** Approval inbox and notification procedures over a seeded database with a test-only entity. */
describe.skipIf(!gate.available)('approvals and notifications tRPC (database)', () => {
  let t: SeededTestDatabase;
  let r: ReturnType<typeof runner>;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    r = runner(t);
    await createClaimsTable(t.client.db);
    await createClaimWorkflow(t);
  }, 120_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const as = (key: string) =>
    createCaller(
      contextFor({
        userId: t.userId(key),
        orgId: t.orgId,
        userType: key === 'candidate' ? 'candidate' : 'staff',
        twoFactorEnabled: true,
      }),
    );
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };

  it('shows the inbox with counts, the request with its trail, and approves', async () => {
    const { request } = await r.submitClaim('employee', { amountPaise: 100n });
    const counts = await as('manager').approvals.inbox.counts();
    expect(counts.byEntityType).toEqual([{ entityType: CLAIM, count: 1 }]);
    const [item] = await as('manager').approvals.inbox.list();
    expect(item).toMatchObject({ requestId: request.id, stepName: 'Manager', onBehalfOfId: null });

    const detail = await as('manager').approvals.request.get({ id: request.id });
    expect(detail.can.decide).toBe(true);
    expect(detail.trail.map((row) => row.action)).toEqual([
      'submit',
      'step_skipped',
      'step_skipped',
      'step_skipped',
    ]);
    expect(detail.request.facts).toMatchObject({ amountPaise: { $bigint: '100' } });

    const approved = await as('manager').approvals.request.approve({
      id: request.id,
      comment: 'Fine',
    });
    expect(approved.status).toBe('approved');
    expect((await as('manager').approvals.inbox.counts()).total).toBe(0);
    const mine = await as('employee').approvals.mine.list({ status: 'approved' });
    expect(mine.map((row) => row.id)).toContain(request.id);
  });

  it('checks permissions and scope on the server', async () => {
    const { request } = await r.submitClaim('employee', { amountPaise: 100n });
    expect(await code(createCaller(contextFor(null)).approvals.inbox.counts())).toBe(
      'UNAUTHORIZED',
    );
    expect(await code(as('candidate').approvals.inbox.counts())).toBe('FORBIDDEN');
    expect(await code(as('interviewer').approvals.request.get({ id: request.id }))).toBe(
      'NOT_FOUND',
    );
    expect(await code(as('interviewer').approvals.request.approve({ id: request.id }))).toBe(
      'NOT_FOUND',
    );
    expect(await code(as('employee').approvals.request.approve({ id: request.id }))).toBe(
      'FORBIDDEN',
    );
    expect(
      await code(as('manager').approvals.request.sendBack({ id: request.id, comment: '' })),
    ).toBe('BAD_REQUEST');
    expect(
      await code(
        as('hrexec').approvals.request.reassign({
          requestId: request.id,
          toUserId: t.userId('director'),
          comment: 'x',
        }),
      ),
    ).toBe('FORBIDDEN');
    const reader = await as('hrexec').approvals.request.search({ entityType: CLAIM });
    expect(reader.map((row) => row.id)).toContain(request.id);
    expect(await code(as('employee').approvals.request.search())).toBe('FORBIDDEN');
    const sentBack = await as('manager').approvals.request.sendBack({
      id: request.id,
      comment: 'Add receipts',
    });
    expect(sentBack.status).toBe('sent_back');
    expect((await as('employee').approvals.request.withdraw({ id: request.id })).status).toBe(
      'withdrawn',
    );
  });

  it('bulk-approves with a result per item', async () => {
    const one = await r.submitClaim('employee', { amountPaise: 100n });
    const two = await r.submitClaim('employee', { amountPaise: 100n });
    const own = await r.submitClaim('manager', { amountPaise: 100n }); // manager is the maker
    const missing = '00000000-0000-4000-8000-000000000000';
    const results = await as('manager').approvals.bulkApprove({
      ids: [one.request.id, two.request.id, own.request.id, missing],
    });
    expect(results).toEqual([
      { id: one.request.id, ok: true, status: 'approved' },
      { id: two.request.id, ok: true, status: 'approved' },
      { id: own.request.id, ok: false, error: 'errors.approvals.makerChecker' },
      { id: missing, ok: false, error: 'errors.core.notFound' },
    ]);
  });

  it('bulk approve refuses a request the viewer is the subject of', async () => {
    const db = t.client.db;
    const [manager] = await db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, t.orgId), eq(people.userId, t.userId('manager'))));
    // About the hiring manager, who holds the first step's role: assigned to someone else, so an
    // assignment from before the subject rule is simulated for one of them.
    const stale = await r.submitClaim('employee', { amountPaise: 100n, subjectId: manager!.id });
    await db
      .update(approvalAssignments)
      .set({ approverId: t.userId('manager') })
      .where(
        and(
          eq(approvalAssignments.requestId, stale.request.id),
          eq(approvalAssignments.status, 'pending'),
        ),
      );
    const fresh = await r.submitClaim('employee', { amountPaise: 100n, subjectId: manager!.id });
    const results = await as('manager').approvals.bulkApprove({
      ids: [stale.request.id, fresh.request.id],
    });
    expect(results).toEqual([
      { id: stale.request.id, ok: false, error: 'errors.approvals.subjectChecker' },
      // Never assigned and not a reader of approvals: the request does not exist for them.
      { id: fresh.request.id, ok: false, error: 'errors.core.notFound' },
    ]);
  });

  it('manages my delegations', async () => {
    const created = await as('manager').approvals.delegations.create({
      delegateId: t.userId('interviewer'),
      startsOn: '2020-01-01',
      endsOn: '2099-12-31',
      entityTypes: [CLAIM],
    });
    const { request } = await r.submitClaim('employee', { amountPaise: 100n });
    const [item] = (await as('interviewer').approvals.inbox.list()).filter(
      (row) => row.requestId === request.id,
    );
    expect(item?.onBehalfOfId).toBe(t.userId('manager'));
    expect((await as('interviewer').approvals.delegations.list()).map((d) => d.id)).toContain(
      created.id,
    );
    expect(await code(as('interviewer').approvals.delegations.revoke({ id: created.id }))).toBe(
      'FORBIDDEN',
    );
    expect(await code(as('director').approvals.delegations.revoke({ id: created.id }))).toBe(
      'NOT_FOUND',
    );
    const revoked = await as('manager').approvals.delegations.revoke({ id: created.id });
    expect(revoked.revokedAt).not.toBeNull();
    expect(
      (await as('interviewer').approvals.inbox.list()).filter(
        (row) => row.requestId === request.id,
      ),
    ).toEqual([]);
  });

  it('lists, counts and marks in-app notifications and switches preferences', async () => {
    // Earlier tests notified the manager of assignments.
    const unread = await as('manager').notifications.unreadCount();
    expect(unread).toBeGreaterThan(0);
    const list = await as('manager').notifications.list({ limit: 5 });
    expect(list[0]).toMatchObject({ eventKey: 'approvals.request.assigned' });
    expect(await as('manager').notifications.markRead({ ids: [list[0]!.id] })).toBe(1);
    expect(await as('manager').notifications.unreadCount()).toBe(unread - 1);
    await as('manager').notifications.markAllRead();
    expect(await as('manager').notifications.unreadCount()).toBe(0);
    // Another user cannot mark them.
    expect(await as('employee').notifications.markRead({ ids: [list[1]!.id] })).toBe(0);

    await as('manager').notifications.preferences.set({
      eventKey: 'approvals.request.assigned',
      channel: 'email',
      enabled: false,
    });
    const preferences = await as('manager').notifications.preferences.get();
    expect(
      preferences.find((p) => p.eventKey === 'approvals.request.assigned' && p.channel === 'email'),
    ).toMatchObject({ enabled: false, mandatory: false });
    expect(
      await code(
        as('manager').notifications.preferences.set({
          eventKey: 'approvals.request.escalated',
          channel: 'in_app',
          enabled: false,
        }),
      ),
    ).toBe('BAD_REQUEST');
  });
});
