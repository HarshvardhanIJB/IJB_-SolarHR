import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  approveRequest,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  clearanceView,
  issueHandover,
  openClearance,
  setClearanceLine,
  submitClearance,
} from '@solarhr/module-assets';
import { demoAssetId, seedAssetsForTest } from '@solarhr/module-assets/testing';
import {
  addRecovery,
  getSettlement,
  getSettlementFigures,
  recomputeSettlement,
  removeRecovery,
  sendForVerification,
  startSettlement,
} from './index';
import { staleOf, loadSettlement } from './settlements';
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
 * WP-54: approved recoveries of the asset register's exit clearance reach the settlement without
 * anyone typing an amount. They carry their clearance line and cannot be removed by hand. Once the
 * person has an asset clearance the register is the only source of asset recoveries: a typed one is
 * refused, and one typed before blocks the settlement until it is removed. A clearance approved
 * after the settlement was computed makes it stale. Invented people.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('asset-register recoveries in a settlement (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  let hr: Actor;
  let chetanId: string;
  let settlementId = '';
  const direct = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedSettlementsForTest(t);
    await seedAssetsForTest(t);
    st = await startStory(t, { prefix: 'FAR' });
    await lockAugust(st);
    chetanId = st.team.fx.persons.chetan;
    hr = await t.actor('hradmin');
    // A safety helmet with no purchase record: the policy's ₹650 when it is not returned.
    await direct(hr, (s) =>
      issueHandover(
        s,
        {
          personId: chetanId,
          items: [{ typeId: demoAssetId('type:HELMET'), quantity: 1 }],
        },
        { store: store.store },
      ),
    );
    pinAllClocks(at('2026-09-20'));
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await store?.cleanup();
    await t?.drop();
  });

  const figures = (why: string) =>
    as(st, st.preparer, (s) => getSettlementFigures(s, { id: settlementId, reason: why }));
  let clearanceId = '';

  it('opens with no register recovery; an item never in the register may be typed while there is no clearance', async () => {
    const row = await as(st, st.preparer, (s) =>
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
    );
    settlementId = row.id;
    await as(st, st.preparer, (s) =>
      addRecovery(s, {
        id: settlementId,
        label: 'Site torch never registered',
        amountPaise: 30_000n,
        type: 'asset',
      }),
    );
    const view = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(view.assetRecoveries).toEqual([]);
    expect(view.recoveries!.map((r) => r.type)).toEqual(['asset']);
    expect(view.stale).toEqual([]);
  });

  it('once a clearance exists, a typed asset recovery is refused and the one already typed blocks the settlement', async () => {
    const opened = await direct(hr, (s) =>
      openClearance(s, { personId: chetanId, clearanceDate: '2026-09-18' }),
    );
    clearanceId = opened.id;
    const row = await as(st, st.preparer, (s) => loadSettlement(s, settlementId));
    expect(await as(st, st.preparer, (s) => staleOf(s, row))).toEqual(['assets_changed']);
    await as(st, st.preparer, (s) =>
      recomputeSettlement(s, { id: settlementId }, { now: at('2026-09-20') }),
    );
    expect((await figures('Checking the block')).problems).toContain('ASSET_RECOVERY_TWICE');
    const blocked = await as(st, st.preparer, (s) => loadSettlement(s, settlementId));
    expect(blocked.resultStatus).toBe('blocked');
    await expect(
      as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId })),
    ).rejects.toMatchObject({ code: 'errors.settlements.notComputed' });
    // A new typed asset recovery is refused; other kinds are not.
    await expect(
      as(st, st.preparer, (s) =>
        addRecovery(s, { id: settlementId, label: 'Torch', amountPaise: 10_000n, type: 'asset' }),
      ),
    ).rejects.toMatchObject({ code: 'errors.settlements.assetInClearance' });
    await as(st, st.preparer, (s) =>
      addRecovery(s, {
        id: settlementId,
        label: 'Salary advance',
        amountPaise: 50_000n,
        type: 'advance',
      }),
    );
    // The typed one goes; the block with it.
    const typed = (
      await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }))
    ).recoveries!.find((r) => r.type === 'asset')!;
    await as(st, st.preparer, (s) => removeRecovery(s, { id: settlementId, recoveryId: typed.id }));
    expect((await figures('Checking the block is gone')).problems).not.toContain(
      'ASSET_RECOVERY_TWICE',
    );
  });

  it('goes stale when the clearance is approved, and the recompute carries the line nobody typed', async () => {
    const view = await direct(hr, (s) => clearanceView(s, chetanId));
    const line = view.clearance!.lines.find((l) => l.description.includes('helmet'))!;
    await direct(hr, (s) => setClearanceLine(s, { lineId: line.id, outcome: 'not_returned' }));
    const { approvalRequestId } = await direct(hr, (s) => submitClearance(s, clearanceId));
    // Whoever the engine asked: the payroll story adds a second HR administrator.
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
      [approvalRequestId],
    );
    const approver = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
    await direct(approver, (s) => approveRequest(s, approvalRequestId));

    const row = await as(st, st.preparer, (s) => loadSettlement(s, settlementId));
    expect(await as(st, st.preparer, (s) => staleOf(s, row))).toEqual(['assets_changed']);
    await as(st, st.preparer, (s) =>
      recomputeSettlement(s, { id: settlementId }, { now: at('2026-09-20') }),
    );
    const after = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(after.stale).toEqual([]);
    expect(after.assetRecoveries).toEqual([{ id: line.id, label: line.description, clearanceId }]);
    expect(after.recoveries!.map((r) => r.type)).toEqual(['advance']);
    const shown = await figures('Checking the asset recovery');
    expect(shown.assetRecoveries).toEqual([
      { id: line.id, label: line.description, amount: '65000' },
    ]);
    expect(JSON.stringify(shown.result, (_k, v) => (typeof v === 'bigint' ? `${v}` : v))).toContain(
      'asset_1',
    );
    // A register line cannot be removed on the settlement.
    await expect(
      as(st, st.preparer, (s) => removeRecovery(s, { id: settlementId, recoveryId: line.id })),
    ).rejects.toMatchObject({ code: 'errors.core.notFound' });
  });
});
