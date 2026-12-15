import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { exitCases, exitClearanceItems } from '@solarhr/db';
import { loadActor, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { clearRuleBookCache } from '@solarhr/module-rules';
import {
  approveSettlement,
  getSettlement,
  getSettlementFigures,
  sendForVerification,
  verifySettlement,
} from '@solarhr/module-settlements';
import {
  as,
  at,
  lockAugust,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from '@solarhr/module-settlements/testing';
import {
  decideExit,
  noticeChoices,
  raiseExit,
  setOffboardingClockOverride,
  signOffItem,
} from './index';
import { CLEARANCE_PERMISSIONS } from './permissions';
import { HR_REASONS } from './pure/stages';
import { seedOffboardingForTest } from './testing';

/*
 * The releases that are true for each kind of exit, what "in lieu" does to the settlement, and the
 * clearance hold on a real settlement already sent: an item taken back stops the check and the
 * approval. A payroll story of invented people, "today" pinned to 20 September 2026.
 */

const gate = await databaseTestGate();
const TODAY = at('2026-09-20');
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
};

describe.skipIf(!gate.available)('notice releases and the held settlement (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;
  let hr: Actor;
  let desk: Actor;
  let caseId = '';
  let settlementId = '';
  const direct = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const view = () => as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
  const choices = (reason: (typeof HR_REASONS)[number]) =>
    direct(hr, (s) => noticeChoices(s, { reason, lastDay: '2026-09-18' }));
  const terminate = (personId: string) =>
    direct(hr, (s) =>
      raiseExit(s, {
        personId,
        reason: 'termination',
        noticeStart: '2026-09-01',
        lastDay: '2026-09-18',
        release: 'in_lieu',
        releaseReason: 'Notice paid in lieu (invented)',
      }),
    );
  const items = () =>
    t.client.db.select().from(exitClearanceItems).where(eq(exitClearanceItems.caseId, caseId));
  const sign = (itemId: string, status: 'cleared' | 'not_cleared') =>
    direct(desk, (s) =>
      signOffItem(s, { itemId, status, note: status === 'cleared' ? null : 'Laptop is back out' }),
    );

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    await seedOffboardingForTest(t);
    st = await startStory(t, { prefix: 'OFN' });
    await lockAugust(st);
    pinAllClocks(TODAY);
    setOffboardingClockOverride(() => TODAY);
    hr = await t.actor('hradmin');
    desk = {
      ...(await t.actor('interviewer')),
      grants: CLEARANCE_PERMISSIONS.map((permission) => ({
        permission,
        scopeType: 'all' as const,
        scopeRef: null,
        departmentIds: [],
        roleKey: 'test',
      })),
    };
  }, 900_000);

  afterAll(async () => {
    setOffboardingClockOverride(null);
    pinAllClocks(null);
    await t?.drop();
  });

  it('offers each kind only what is true for it, with a policy that pays notice in lieu', async () => {
    const offered: Record<string, unknown> = {};
    for (const reason of HR_REASONS) offered[reason] = await choices(reason);
    const pays = { releases: ['none', 'waiver', 'in_lieu'], inLieu: 'offered' };
    const waives = { releases: ['none', 'waiver'], inLieu: 'not_for_kind' };
    const nothing = { releases: ['none'], inLieu: 'not_for_kind' };
    expect(offered).toEqual({
      termination: pays,
      retrenchment: pays,
      dismissal: waives,
      retirement: waives,
      end_of_contract: waives,
      death: nothing,
      disablement: nothing,
    });
  });

  it('opens a settlement that pays the notice when a termination is in lieu', async () => {
    caseId = (await terminate(st.team.fx.persons.chetan)).id;
    const [row] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, caseId));
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
      [row!.approvalRequestId],
    );
    const approver = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
    await direct(approver, (s) => decideExit(s, { caseId, action: 'approve' }));
    const [after] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, caseId));
    settlementId = after!.settlementId!;
    const figures = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Checking the notice line' }),
    );
    const text = JSON.stringify(figures.result, (_k, v) => (typeof v === 'bigint' ? `${v}` : v));
    expect(text).toContain('notice_pay');
    expect(text).not.toContain('notice_recovery');
  });

  it('says on the draft why it cannot be sent, with the exit, before anyone tries', async () => {
    expect(await view()).toMatchObject({
      status: 'draft',
      resultStatus: 'ok',
      // Payroll has its sign-off queue, not the case's page: it is told, with no link to follow.
      blocks: [{ code: 'CLEARANCE_PENDING', href: null }],
      can: { send: false },
    });
    expect(
      await refusal(as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }))),
    ).toBe('errors.settlements.blocked');
    for (const item of await items()) await sign(item.id, 'cleared');
    expect(await view()).toMatchObject({ blocks: [], can: { send: true } });
  });

  it('cannot be checked or approved once a clearance item is taken back after sending', async () => {
    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    const [item] = await items();
    await sign(item!.id, 'not_cleared');
    expect(
      await refusal(as(st, st.verifier, (s) => verifySettlement(s, { id: settlementId }))),
    ).toBe('errors.settlements.blocked');
    await sign(item!.id, 'cleared');

    // Two connections at once: a sign-off takes the item back and holds its transaction open while
    // the verifier presses. The check must wait for it and then see the open item.
    let commit!: () => void;
    const held = new Promise<void>((resolve) => (commit = resolve));
    let signed!: () => void;
    const taken = new Promise<void>((resolve) => (signed = resolve));
    const signing = direct(desk, async (s) => {
      await signOffItem(s, { itemId: item!.id, status: 'not_cleared', note: 'Laptop is back out' });
      signed();
      await held;
    });
    await Promise.race([taken, signing]);
    let settled = false;
    const checking = refusal(
      as(st, st.verifier, (s) => verifySettlement(s, { id: settlementId })),
    ).finally(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled).toBe(false);
    commit();
    await signing;
    expect(await checking).toBe('errors.settlements.blocked');
    expect((await view()).status).toBe('verifying');

    await sign(item!.id, 'cleared');
    await as(st, st.verifier, (s) => verifySettlement(s, { id: settlementId }));
    await sign(item!.id, 'not_cleared');
    expect(
      await refusal(as(st, st.approver, (s) => approveSettlement(s, { id: settlementId }))),
    ).toBe('errors.settlements.blocked');
    expect((await view()).status).toBe('verified');
  });

  it('does not offer in lieu, or take it, when the settlement policy does not pay it', async () => {
    // The organisation switches paying a notice shortfall off.
    const client = await t.client.pool.connect();
    try {
      await client.query('begin');
      await client.query(`set local session_replication_role = replica`);
      await client.query(
        `update rule_versions set values = jsonb_set(values, '{pay_notice_shortfall,value}', 'false')
          where org_id = $1 and pack_key = 'settlement_policy'`,
        [t.orgId],
      );
      await client.query('commit');
    } finally {
      client.release();
    }
    // A raw update moves no revision: drop the cached book.
    clearRuleBookCache(t.orgId);
    expect(await choices('termination')).toEqual({
      releases: ['none', 'waiver'],
      inLieu: 'policy_off',
    });
    expect(await refusal(terminate(st.team.fx.persons.bala))).toBe(
      'errors.offboarding.inLieuNotPaid',
    );
  });
});
