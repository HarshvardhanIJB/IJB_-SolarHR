import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveRequest, withScope, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  clearRuleBookCache,
  createDraft,
  getPackView,
  getVersionDetail,
  ruleBookLoads,
  ruleRepository,
  saveDraft,
  seedStatutoryRules,
  submitDraft,
} from './index';

const gate = await databaseTestGate();

/*
 * One approval must not rebuild the rule book inside the decision's transaction: the book is
 * validated once when the draft is checked (from the cache), the revision counter moves once, and
 * the next read rebuilds the book lazily, once.
 */
describe.skipIf(!gate.available)('cost of one approval (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, await t.actor(key), work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
  });
  afterAll(() => t?.drop());

  it('builds the rule book at most once per approval, and not inside the approval', async () => {
    const scope = { country: 'IN', state: 'MH' };
    const view = await as('admin', (s) => getPackView(s, 'professional_tax', '2026-06-15', scope));
    const base = view.resolved.version!;
    const draft = await as('payroll', (s) =>
      createDraft(s, {
        mode: 'new_effective',
        baseVersionId: base.id,
        effectiveFrom: '2027-01-01',
      }),
    );
    const current = (await as('payroll', (s) => getVersionDetail(s, draft.id))).fields.find(
      (f) => f.field === 'annual_cap',
    )!.value as { kind: 'money'; paise: string };
    await as('payroll', (s) =>
      saveDraft(s, draft.id, {
        values: { annual_cap: { kind: 'money', paise: String(BigInt(current.paise) + 100n) } },
      }),
    );
    await as('payroll', (s) => submitDraft(s, draft.id));
    const requestId = (await as('payroll', (s) => getVersionDetail(s, draft.id))).request!.id;

    // Warm cache, as in a running server.
    await as('hradmin', (s) => ruleRepository(s).loadRuleBook());
    const before = ruleBookLoads();
    const started = performance.now();
    await as('hradmin', (s) => approveRequest(s, requestId));
    const ms = performance.now() - started;
    const during = ruleBookLoads() - before;
    // Lazy rebuild on the next read.
    const lazyStarted = performance.now();
    await as('hradmin', (s) => ruleRepository(s).loadRuleBook());
    const lazyMs = performance.now() - lazyStarted;
    await as('hradmin', (s) => ruleRepository(s).loadRuleBook());
    const afterRead = ruleBookLoads() - before;
    console.info(
      `APPROVAL ${ms.toFixed(0)} ms (one lazy rebuild ${lazyMs.toFixed(0)} ms), ${during} book loads during, ${afterRead} after two reads`,
    );
    expect(during).toBe(0);
    expect(afterRead).toBe(1);
    clearRuleBookCache();
  });
});
