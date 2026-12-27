import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { ConflictError } from '../errors';
import { approveRequest, rejectRequest, sendBackRequest } from './engine';
import { getRequestDetail } from './queries';
import { defineApprovalEntity } from './registry';
import { insertWorkflowVersion } from './workflows';
import { createClaimsTable, createClaimWorkflow, runner, WORKFLOW_START } from './test-fixture';

const gate = await databaseTestGate();

/** A kind whose approvers must have done something first. */
const GUARDED = 'test.guarded';
const ready = new Set<string>();
const asked: string[] = [];

defineApprovalEntity({
  entityType: GUARDED,
  beforeApprove: async ({ session }) => {
    asked.push(session.actor.userId!);
    if (!ready.has(session.actor.userId!)) throw new ConflictError('errors.test.notReady');
  },
});

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => (error as { code?: string }).code,
  );

describe.skipIf(!gate.available)('a condition before approving (database)', () => {
  let t: SeededTestDatabase;
  let r: ReturnType<typeof runner>;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    r = runner(t);
    await createClaimsTable(t.client.db);
    await createClaimWorkflow(t);
    await insertWorkflowVersion(t.client.db, t.orgId, {
      entityType: GUARDED,
      name: 'Test guarded approval',
      effectiveFrom: WORKFLOW_START,
      fallbackRoleKey: 'hr_admin',
      steps: [
        { name: 'Manager', approver: { kind: 'role', ref: 'hiring_manager' } },
        { name: 'Director', approver: { kind: 'role', ref: 'director' } },
      ],
    });
  });
  afterAll(() => t?.drop());

  const submit = async () =>
    (await r.submitClaim('employee', {}, { entityType: GUARDED })).request.id;
  const stateOf = async (requestId: string) => {
    const detail = await r.as('employee', (s) => getRequestDetail(s, requestId));
    return [detail.request.status, detail.trail.map((row) => row.action).join(' ')];
  };

  it('refuses each approver at each step until the module lets them, recording nothing', async () => {
    const id = await submit();
    const before = await stateOf(id);
    expect(await codeOf(r.as('manager', (s) => approveRequest(s, id)))).toBe(
      'errors.test.notReady',
    );
    expect(await stateOf(id)).toEqual(before);
    ready.add(t.userId('manager'));
    expect((await r.as('manager', (s) => approveRequest(s, id))).status).toBe('pending');
    expect(await codeOf(r.as('director', (s) => approveRequest(s, id)))).toBe(
      'errors.test.notReady',
    );
    ready.add(t.userId('director'));
    expect((await r.as('director', (s) => approveRequest(s, id))).status).toBe('approved');
    ready.clear();
  });

  it('is not asked about a rejection or a send back, which need no such thing', async () => {
    asked.length = 0;
    const rejected = await submit();
    const returned = await submit();
    expect((await r.as('manager', (s) => rejectRequest(s, rejected))).status).toBe('rejected');
    expect(
      (await r.as('manager', (s) => sendBackRequest(s, returned, { comment: 'Again, please.' })))
        .status,
    ).toBe('sent_back');
    expect(asked).toEqual([]);
  });

  it('leaves a kind without the condition as it was', async () => {
    asked.length = 0;
    const { request } = await r.submitClaim('employee');
    expect((await r.as('manager', (s) => approveRequest(s, request.id))).status).toBe('pending');
    expect((await r.as('director', (s) => approveRequest(s, request.id))).status).toBe('approved');
    expect(asked).toEqual([]);
  });
});
