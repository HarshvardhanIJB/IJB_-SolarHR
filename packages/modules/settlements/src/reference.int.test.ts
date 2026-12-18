import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import type { ScopedSession } from '@solarhr/core';
import { referenceOf, startSettlement } from './index';
import { as, at, pinAllClocks, seedSettlementsForTest, startStory, type Story } from './testing';

/*
 * The reference a settlement prints is the first six digits of its id and the leaving month. Two ids
 * can share those digits, so the id is drawn again until they are free: also when two settlements
 * are opened at the same moment. The draws are fixed here, to make the clash happen.
 */

const gate = await databaseTestGate();
const NOW = at('2026-09-28');

describe.skipIf(!gate.available)('settlement references (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    st = await startStory(t, { prefix: 'SRF' });
    pinAllClocks(NOW);
  }, 300_000);
  afterAll(async () => {
    pinAllClocks(null);
    await t?.drop();
  });

  const drawing = (...ids: string[]) => {
    let n = 0;
    return () => ids[n++]!;
  };
  const open = (s: ScopedSession, person: 'asha' | 'bala', newId: () => string) =>
    startSettlement(
      s,
      {
        personId: st.team.fx.persons[person],
        lastWorkingDay: '2026-09-18',
        reason: 'resignation',
        noticeServedDays: 30,
        noticeRequiredDays: 30,
      },
      { now: NOW, newId },
    );

  it('two settlements of one month opened at once never print the same reference', async () => {
    let pid = 0;
    const started: { second?: ReturnType<typeof open> } = {};
    // Asha's is open in its own transaction, held until Bala's, which drew the same digits, waits.
    const first = await as(st, st.preparer, async (s) => {
      const row = await open(s, 'asha', drawing('abcdef01-0000-4000-8000-000000000001'));
      started.second = as(st, st.preparer, async (other) => {
        await other.tx.execute(sql`set local lock_timeout = '20s'`);
        const { rows } = await other.tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid`,
        );
        pid = rows[0]!.pid;
        return open(
          other,
          'bala',
          drawing('abcdef02-0000-4000-8000-000000000002', '12345602-0000-4000-8000-000000000002'),
        );
      });
      // Its failure is read below; nothing is unhandled if the wait here fails first.
      started.second.catch(() => undefined);
      await expect
        .poll(
          async () =>
            (
              await t.client.pool.query<{ n: number }>(
                `select count(*)::int as n from pg_stat_activity
                  where pid = $1 and wait_event_type = 'Lock'`,
                [pid],
              )
            ).rows[0]!.n,
          { timeout: 15_000, interval: 25 },
        )
        .toBe(1);
      return row;
    });
    const other = await started.second!;
    expect(referenceOf(first)).toBe('FNF-ABCDEF (Sep 2026)');
    expect(referenceOf(other)).toBe('FNF-123456 (Sep 2026)');
  }, 120_000);
});
