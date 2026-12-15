import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  approveRequest,
  sendBackRequest,
  systemActor,
  withdrawRequestAsSystem,
  withScope,
} from '@solarhr/core';
import { allowNoSettlementGates } from './gates';
import {
  approveSettlement,
  getSettlement,
  registerSettlementGate,
  requireSettlementGates,
  sendBackSettlement,
  sendForVerification,
  startSettlement,
  verifySettlement,
} from './index';
import {
  as,
  at,
  lockAugust,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * The seam another module blocks a final settlement through (WP-54): a blocked draft is computed
 * and read as usual, but is not sent, verified or approved while the gate holds, and goes on the
 * moment it opens, with no recompute. Invented people.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('a gate in front of a final settlement (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;
  let id = '';
  let remove: (() => void) | null = null;
  let chetanId = '';
  const shut = () => {
    remove = registerSettlementGate('test.gate', async (_s, row) =>
      row.personId === chetanId ? [{ code: 'CLEARANCE_PENDING', href: '/somewhere' }] : [],
    );
  };
  const open = () => remove?.();
  const view = () => as(st, st.preparer, (s) => getSettlement(s, { id }));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    st = await startStory(t, { prefix: 'FAG' });
    await lockAugust(st);
    chetanId = st.team.fx.persons.chetan;
    pinAllClocks(at('2026-09-20'));
    shut();
    id = (
      await as(st, st.preparer, (s) =>
        startSettlement(
          s,
          {
            personId: chetanId,
            lastWorkingDay: '2026-09-18',
            reason: 'resignation',
            noticeServedDays: 30,
            noticeRequiredDays: 60,
          },
          { now: at('2026-09-20') },
        ),
      )
    ).id;
  }, 900_000);

  afterAll(async () => {
    open();
    pinAllClocks(null);
    await t?.drop();
  });

  it('computes and reads a blocked draft, and will not send it', async () => {
    expect(await view()).toMatchObject({
      status: 'draft',
      resultStatus: 'ok',
      blocks: [{ code: 'CLEARANCE_PENDING', href: '/somewhere' }],
      can: { send: false },
    });
    await expect(as(st, st.preparer, (s) => sendForVerification(s, { id }))).rejects.toMatchObject({
      code: 'errors.settlements.blocked',
    });
  });

  const viewAs = (actor: Story['preparer']) => as(st, actor, (s) => getSettlement(s, { id }));
  const approvalRequest = async () =>
    (
      await t.client.pool.query<{ id: string }>(
        `select id from approval_requests
          where entity_id = $1 and entity_type = 'settlements.settlement_approval'
            and status = 'pending'`,
        [id],
      )
    ).rows[0]!.id;

  /**
   * The screen's action beside someone holding the request's lock, as the inbox does first: it
   * waits, and holds nothing of the settlement row meanwhile, so the inbox can go on to take it.
   */
  const besideTheInbox = async (
    entityType: string,
    act: () => Promise<unknown>,
    held: 'pending' | 'sent_back' = 'pending',
  ) => {
    const client = await t.client.pool.connect();
    let acting: Promise<unknown>;
    try {
      await client.query('begin');
      await client.query(
        `select id from approval_requests
          where entity_id = $1 and entity_type = $2 and status = $3 for update`,
        [id, entityType, held],
      );
      let settled = false;
      acting = act().finally(() => (settled = true));
      acting.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
      await client.query('select id from settlements where id = $1 for update nowait', [id]);
      await client.query('commit');
    } finally {
      await client.query('rollback');
      client.release();
    }
    await acting;
  };

  it('goes on once the gate opens, and stops again at verification if it shuts', async () => {
    open();
    expect(await view()).toMatchObject({ blocks: [], can: { send: true } });
    await as(st, st.preparer, (s) => sendForVerification(s, { id }));
    // Sent back from the settlement's own screen.
    const verification = 'settlements.settlement_verification';
    await besideTheInbox(verification, () =>
      as(st, st.verifier, (s) => sendBackSettlement(s, { id, comment: 'Look again' })),
    );
    // Sent back from the inbox, and sent again from the settlement.
    await as(st, st.preparer, (s) => sendForVerification(s, { id }));
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select id from approval_requests
        where entity_id = $1 and entity_type = $2 and status = 'pending'`,
      [id, verification],
    );
    await as(st, st.verifier, (s) => sendBackRequest(s, rows[0]!.id, { comment: 'Once more' }));
    await besideTheInbox(
      verification,
      () => as(st, st.preparer, (s) => sendForVerification(s, { id })),
      'sent_back',
    );
    shut();
    expect((await viewAs(st.verifier)).can.verify).toBe(false);
    await expect(as(st, st.verifier, (s) => verifySettlement(s, { id }))).rejects.toMatchObject({
      code: 'errors.settlements.blocked',
    });
    expect((await view()).status).toBe('verifying');
    open();
    await besideTheInbox('settlements.settlement_verification', () =>
      as(st, st.verifier, (s) => verifySettlement(s, { id })),
    );
    expect((await view()).status).toBe('verified');
  });

  it('stops at approval too: from the settlement and straight from the inbox', async () => {
    shut();
    expect((await viewAs(st.approver)).can.approve).toBe(false);
    await expect(as(st, st.approver, (s) => approveSettlement(s, { id }))).rejects.toMatchObject({
      code: 'errors.settlements.blocked',
    });
    const request = await approvalRequest();
    await expect(as(st, st.approver, (s) => approveRequest(s, request))).rejects.toMatchObject({
      code: 'errors.settlements.blocked',
    });
    expect((await view()).status).toBe('verified');
    open();
    // A settlement's request is not one the system may close, whatever actor asks.
    await expect(
      withScope(t.client.db, systemActor(t.orgId), (s) =>
        withdrawRequestAsSystem(s, request, {
          comment: 'Not this type',
          causedBy: { entityType: 'test.cause', entityId: id },
        }),
      ),
    ).rejects.toMatchObject({ code: 'errors.core.accessDenied' });
  });

  it('fails closed when a gate throws', async () => {
    const remove = registerSettlementGate('test.broken', async () => {
      throw new Error('the gate could not answer');
    });
    await expect(as(st, st.approver, (s) => approveSettlement(s, { id }))).rejects.toThrow(
      'the gate could not answer',
    );
    remove();
    expect((await view()).status).toBe('verified');
  });

  it('takes a request made while it waits for the row in the same order', async () => {
    // A verify finishing at once makes the approval's request after the sender looked for it: said
    // here by opening the request only once the row is already waited for.
    const request = await approvalRequest();
    const status = `update approval_requests set status = $2 where id = $1`;
    await t.client.pool.query(status, [request, 'withdrawn']);
    const row = await t.client.pool.connect();
    const inbox = await t.client.pool.connect();
    const pause = () => new Promise((resolve) => setTimeout(resolve, 500));
    let sending: Promise<unknown>;
    try {
      await row.query('begin');
      await row.query('select id from settlements where id = $1 for update', [id]);
      await row.query(status, [request, 'pending']);
      await inbox.query('begin');
      const held = inbox.query('select id from approval_requests where id = $1 for update', [
        request,
      ]);
      await pause();
      let settled = false;
      sending = as(st, st.approver, (s) =>
        sendBackSettlement(s, { id, comment: 'Check the last day' }),
      ).finally(() => (settled = true));
      sending.catch(() => undefined);
      await pause();
      expect(settled).toBe(false);
      await row.query('commit');
      await held;
      await pause();
      // The inbox's next step: the row must be free for it.
      await inbox.query('select id from settlements where id = $1 for update nowait', [id]);
      await inbox.query('commit');
    } finally {
      await row.query('rollback');
      await inbox.query('rollback');
      row.release();
      inbox.release();
    }
    await sending;
    expect((await view()).status).toBe('draft');
    await as(st, st.preparer, (s) => sendForVerification(s, { id }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id }));
  });

  it('lets nothing forward with no gate registered at all, unless that was said', async () => {
    open();
    allowNoSettlementGates(false);
    try {
      expect(() => requireSettlementGates(['test.gate'])).toThrow('test.gate');
      expect((await viewAs(st.approver)).blocks).toEqual([{ code: 'GATE_MISSING', href: null }]);
      await expect(as(st, st.approver, (s) => approveSettlement(s, { id }))).rejects.toMatchObject({
        code: 'errors.settlements.gateMissing',
      });
    } finally {
      allowNoSettlementGates();
    }
    shut();
    expect(() => requireSettlementGates(['test.gate'])).not.toThrow();
    open();
    await besideTheInbox('settlements.settlement_approval', () =>
      as(st, st.approver, (s) => approveSettlement(s, { id })),
    );
    expect((await view()).status).toBe('approved');
  });
});
