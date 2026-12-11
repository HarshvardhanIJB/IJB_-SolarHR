import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveRequest, withScope, type Actor, type ScopedSession } from '@solarhr/core';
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
 * anyone typing an amount. They carry their clearance line, cannot be removed by hand, sit apart
 * from typed recoveries (a typed `asset` recovery stays possible for things never in the register),
 * and a clearance approved after the settlement was computed makes it stale. Invented people.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('asset-register recoveries in a settlement (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  let hr: Actor;
  let admin: Actor;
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
    admin = await t.actor('admin');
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

  it('opens with no register recovery while the clearance is not approved', async () => {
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
    const view = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(view.assetRecoveries).toEqual([]);
    expect(view.stale).toEqual([]);
  });

  it('goes stale when the clearance is approved, and the recompute carries the line', async () => {
    const opened = await direct(hr, (s) =>
      openClearance(s, { personId: chetanId, clearanceDate: '2026-09-18' }),
    );
    const view = await direct(hr, (s) => clearanceView(s, chetanId));
    const line = view.clearance!.lines.find((l) => l.description.includes('helmet'))!;
    await direct(hr, (s) => setClearanceLine(s, { lineId: line.id, outcome: 'not_returned' }));
    const { approvalRequestId } = await direct(hr, (s) => submitClearance(s, opened.id));
    await direct(admin, (s) => approveRequest(s, approvalRequestId));

    const row = await as(st, st.preparer, (s) => loadSettlement(s, settlementId));
    expect(await as(st, st.preparer, (s) => staleOf(s, row))).toEqual(['assets_changed']);
    await as(st, st.preparer, (s) =>
      recomputeSettlement(s, { id: settlementId }, { now: at('2026-09-20') }),
    );
    const after = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(after.stale).toEqual([]);
    expect(after.recoveries).toEqual([]);
    expect(after.assetRecoveries).toEqual([
      { id: line.id, label: line.description, clearanceId: opened.id },
    ]);
    const figures = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Checking the asset recovery' }),
    );
    expect(figures.assetRecoveries).toEqual([
      { id: line.id, label: line.description, amount: '65000' },
    ]);
    // The line is a recovery of the result, under its own code.
    expect(
      JSON.stringify(figures.result, (_k, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ).toContain('asset_1');
  });

  it('cannot remove a register line by hand; a typed asset recovery sits apart from it', async () => {
    const view = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    await expect(
      as(st, st.preparer, (s) =>
        removeRecovery(s, { id: settlementId, recoveryId: view.assetRecoveries![0]!.id }),
      ),
    ).rejects.toMatchObject({ code: 'errors.core.notFound' });
    await as(st, st.preparer, (s) =>
      addRecovery(s, {
        id: settlementId,
        label: 'Site torch never registered',
        amountPaise: 30_000n,
        type: 'asset',
      }),
    );
    const after = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(after.recoveries!.map((r) => [r.label, r.type])).toEqual([
      ['Site torch never registered', 'asset'],
    ]);
    expect(after.assetRecoveries).toHaveLength(1);
    const figures = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Checking both recoveries' }),
    );
    expect(figures.recoveries.map((r) => r.amount)).toEqual(['30000']);
    expect(figures.assetRecoveries.map((r) => r.amount)).toEqual(['65000']);
  });
});
