import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  getSettlement,
  registerSettlementGate,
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
    await expect(
      as(st, st.preparer, (s) => sendForVerification(s, { id })),
    ).rejects.toMatchObject({ code: 'errors.settlements.blocked' });
  });

  it('goes on once the gate opens, and stops again at verification if it shuts', async () => {
    open();
    expect(await view()).toMatchObject({ blocks: [], can: { send: true } });
    await as(st, st.preparer, (s) => sendForVerification(s, { id }));
    shut();
    await expect(as(st, st.verifier, (s) => verifySettlement(s, { id }))).rejects.toMatchObject({
      code: 'errors.settlements.blocked',
    });
    expect((await view()).status).toBe('verifying');
    open();
    await as(st, st.verifier, (s) => verifySettlement(s, { id }));
    expect((await view()).status).toBe('verified');
  });
});
