import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  registerTaxDeclarationSource,
  resetTaxDeclarationSource,
  type DeclaredTax,
} from '@solarhr/module-payroll-run';
import {
  approveSettlement,
  getSettlement,
  recomputeSettlement,
  sendForVerification,
  startSettlement,
  verifySettlement,
} from './index';
import { as, at, lockAugust, pinAllClocks, seedSettlementsForTest, startStory } from './testing';
import type { Story } from './testing';

/*
 * A verifier and an approver may not read a tax declaration (the database refuses them), so the
 * check that the figures are still current must not count what they cannot see as a change. The
 * source here stands in for that rule as the database applies it, by the session's user: only the
 * preparer's session is shown the declaration. Invented people.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('a settlement of a person with a declaration (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;
  let id = '';
  let regime: DeclaredTax['regime'] = 'old';

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    st = await startStory(t, { prefix: 'FDT' });
    await lockAugust(st);
    registerTaxDeclarationSource({
      declarationFor: async (s) => {
        const { rows } = await s.tx.execute<{ user_id: string }>(
          sql`select current_setting('app.user_id', true) as user_id`,
        );
        if (rows[0]?.user_id !== st.preparer.userId) return 'withheld';
        return {
          regime,
          regimeReopened: false,
          claims: {},
          rent: [],
          selfOccupiedInterest: null,
          previousEmployers: [],
          parentsSenior: false,
        };
      },
      coveredPeople: async () => new Set<string>(),
      signatures: async () => new Map<string, string>(),
    });
    pinAllClocks(at('2026-09-20'));
    id = (
      await as(st, st.preparer, (s) =>
        startSettlement(
          s,
          {
            personId: st.team.fx.persons.chetan,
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
    resetTaxDeclarationSource();
    pinAllClocks(null);
    await t?.drop();
  });

  it('refuses to send figures computed before the declaration changed', async () => {
    regime = 'new';
    await expect(as(st, st.preparer, (s) => sendForVerification(s, { id }))).rejects.toMatchObject({
      code: 'errors.settlements.stale',
    });
    await as(st, st.preparer, (s) => recomputeSettlement(s, { id }));
    await as(st, st.preparer, (s) => sendForVerification(s, { id }));
  });

  it('is verified and approved by people who may not read the declaration', async () => {
    expect((await as(st, st.verifier, (s) => getSettlement(s, { id }))).stale).toEqual([]);
    await as(st, st.verifier, (s) => verifySettlement(s, { id }));
    await as(st, st.approver, (s) => approveSettlement(s, { id }));
    expect((await as(st, st.approver, (s) => getSettlement(s, { id }))).status).toBe('approved');
  });
});
